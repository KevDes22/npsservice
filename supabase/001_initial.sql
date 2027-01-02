begin;
create table public.services (
 id text primary key check (id ~ '^[a-z0-9-]+$'),
 name text not null, category text not null, icon text not null default 'brief',
 description text not null, deliverables text[] not null default '{}', keywords text[] not null default '{}',
 active boolean not null default false, display_order integer not null default 0
);
create table public.service_faqs (
 id bigint generated always as identity primary key, service_id text references public.services(id),
 question text not null, answer text not null, active boolean not null default false
);
create table public.staff_profiles (
 user_id uuid primary key references auth.users(id) on delete cascade,
 display_name text not null, role text not null check(role in ('reviewer','admin')),
 active boolean not null default true
);
create table public.service_requests (
 id uuid primary key default gen_random_uuid(),
 reference text unique not null default ('NPS-' || upper(replace(gen_random_uuid()::text,'-',''))),
 idempotency_key uuid unique not null,
 service_id text references public.services(id), name text not null, organisation text,
 email text not null, phone text, location text not null, budget text, timeline text, brief text not null,
 privacy_version text not null, status text not null default 'New request'
 check(status in ('New request','Under review','Contacted','Completed')),
 assigned_to uuid references public.staff_profiles(user_id) on delete set null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index requests_status_date on public.service_requests(status,created_at desc);
create table public.request_events (
 id bigint generated always as identity primary key,
 request_id uuid not null references public.service_requests(id) on delete cascade,
 actor uuid references public.staff_profiles(user_id) on delete set null,
 event_type text not null, details jsonb not null default '{}', created_at timestamptz not null default now()
);
create table public.notification_outbox (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null references public.service_requests(id) on delete cascade,
 kind text not null check(kind in ('client_ack','staff_alert')),
 status text not null default 'pending' check(status in ('pending','sending','sent','failed','uncertain')),
 attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
 claimed_until timestamptz, claim_token uuid, last_error text, sent_at timestamptz,
 unique(request_id,kind)
);
create table public.rate_buckets (
 bucket text primary key, hits integer not null, expires_at timestamptz not null
);
-- Browser roles never receive table access. All sensitive operations go through the Worker.
do $$ declare t text; begin
 foreach t in array array['services','service_faqs','staff_profiles','service_requests','request_events','notification_outbox','rate_buckets'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon, authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
grant usage,select on all sequences in schema public to service_role;
create function public.consume_rate(p_bucket text,p_limit int,p_window int) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare n int;
begin
 insert into public.rate_buckets(bucket,hits,expires_at) values(p_bucket,1,now()+make_interval(secs=>p_window))
 on conflict(bucket) do update set hits=case when public.rate_buckets.expires_at<=now() then 1 else public.rate_buckets.hits+1 end,
 expires_at=case when public.rate_buckets.expires_at<=now() then now()+make_interval(secs=>p_window) else public.rate_buckets.expires_at end
 returning hits into n;
 return n<=p_limit;
end $$;
create function public.submit_request(p jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare r public.service_requests; sid text := nullif(p->>'service_id','');
begin
 if sid is not null and not exists(select 1 from public.services where id=sid and active) then
 raise exception 'Inactive or unknown service' using errcode='22023'; end if;
 insert into public.service_requests(idempotency_key,service_id,name,organisation,email,phone,location,budget,timeline,brief,privacy_version)
 values((p->>'idempotency_key')::uuid,sid,p->>'name',p->>'organisation',p->>'email',p->>'phone',p->>'location',p->>'budget',p->>'timeline',p->>'brief',p->>'privacy_version')
 on conflict(idempotency_key) do nothing returning * into r;
 if r.id is null then
 select * into r from public.service_requests where idempotency_key=(p->>'idempotency_key')::uuid;
 -- Refuse reuse of an idempotency key for different data.
 if (r.service_id,r.name,r.organisation,r.email,r.phone,r.location,r.budget,r.timeline,r.brief,r.privacy_version)
 is distinct from (sid,p->>'name',p->>'organisation',p->>'email',p->>'phone',p->>'location',p->>'budget',p->>'timeline',p->>'brief',p->>'privacy_version') then
 raise exception 'Idempotency key conflict' using errcode='23505'; end if;
 else
 insert into public.request_events(request_id,event_type) values(r.id,'created');
 insert into public.notification_outbox(request_id,kind) values(r.id,'client_ack'),(r.id,'staff_alert');
 end if;
 return jsonb_build_object('reference',r.reference);
end $$;
create function public.update_request(p_id uuid,p_actor uuid,p_status text,p_note text,p_assign uuid,p_change_assign boolean) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare r public.service_requests; actor_role text; old_status text;
begin
 select role into actor_role from public.staff_profiles where user_id=p_actor and active;
 if actor_role is null then raise exception 'Forbidden' using errcode='42501'; end if;
 select * into r from public.service_requests where id=p_id for update;
 if r.id is null then raise exception 'Not found' using errcode='P0002'; end if;
 if p_change_assign and actor_role<>'admin' then raise exception 'Forbidden' using errcode='42501'; end if;
 if p_change_assign and p_assign is not null and not exists(select 1 from public.staff_profiles where user_id=p_assign and active) then raise exception 'Inactive assignee' using errcode='22023'; end if;
 old_status:=r.status;
 update public.service_requests set status=coalesce(p_status,status),assigned_to=case when p_change_assign then p_assign else assigned_to end,updated_at=now() where id=p_id returning * into r;
 insert into public.request_events(request_id,actor,event_type,details) values(r.id,p_actor,'updated',jsonb_build_object('old_status',old_status,'status',r.status,'note',p_note,'assigned_to',r.assigned_to));
 return to_jsonb(r)-'idempotency_key';
end $$;
create function public.claim_jobs(p_limit integer) returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 -- Expired sends may have succeeded; do not blindly resend.
 update public.notification_outbox set status='uncertain',last_error='Send lease expired' where status='sending' and claimed_until<now();
 with due as (select id from public.notification_outbox where status='pending' and next_attempt_at<=now() order by next_attempt_at limit least(greatest(p_limit,1),10) for update skip locked),
 claimed as (update public.notification_outbox j set status='sending',attempts=attempts+1,claim_token=gen_random_uuid(),claimed_until=now()+interval '10 minutes' from due where j.id=due.id returning j.*)
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'token',c.claim_token,'kind',c.kind,'reference',r.reference,'email',case when c.kind='client_ack' then r.email else null end,'service_id',r.service_id)), '[]'::jsonb) into result from claimed c join public.service_requests r on r.id=c.request_id;
 return result;
end $$;
create function public.finish_job(p_id uuid,p_token uuid,p_outcome text) returns boolean language plpgsql security invoker set search_path='' as $$
declare changed int;
begin
 if p_outcome not in ('sent','retry','uncertain') then raise exception 'Invalid outcome'; end if;
 update public.notification_outbox set status=case when p_outcome='sent' then 'sent' when p_outcome='uncertain' then 'uncertain' when attempts>=4 then 'failed' else 'pending' end,
 next_attempt_at=now()+make_interval(mins=>5*attempts),sent_at=case when p_outcome='sent' then now() else null end,claim_token=null,claimed_until=null
 where id=p_id and claim_token=p_token and status='sending';
 get diagnostics changed=row_count;
 return changed=1;
end $$;
revoke execute on function public.consume_rate(text,int,int), public.submit_request(jsonb), public.update_request(uuid,uuid,text,text,uuid,boolean), public.claim_jobs(integer), public.finish_job(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.consume_rate(text,int,int), public.submit_request(jsonb), public.update_request(uuid,uuid,text,text,uuid,boolean), public.claim_jobs(integer), public.finish_job(uuid,uuid,text) to service_role;
commit;
