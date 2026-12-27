-- Additive migration: does not alter existing request statuses or notify clients.
begin;
create table if not exists public.lead_outcomes (
  request_id uuid primary key references public.service_requests(id) on delete cascade,
  outcome text not null check (outcome in ('Open','Qualified','Converted','Lost')),
  changed_at timestamptz not null default now(),
  changed_by uuid references public.staff_profiles(user_id) on delete set null
);
alter table public.lead_outcomes enable row level security;
revoke all on public.lead_outcomes from public, anon, authenticated;
grant select,insert,update on public.lead_outcomes to service_role;

create or replace function public.set_lead_outcome(p_actor uuid,p_id uuid,p_outcome text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare prior text; changed public.lead_outcomes;
begin
 if not exists(select 1 from public.staff_profiles where user_id=p_actor and active) then
   raise exception 'Forbidden' using errcode='42501';
 end if;
 if p_outcome is null or p_outcome not in ('Open','Qualified','Converted','Lost') then
   raise exception 'Invalid outcome' using errcode='22023';
 end if;
 -- Serialize outcome updates per request and retain audit history.
 perform 1 from public.service_requests where id=p_id for update;
 if not found then raise exception 'Request not found' using errcode='P0002'; end if;
 select outcome into prior from public.lead_outcomes where request_id=p_id;
 prior := coalesce(prior,'Open');
 if prior<>p_outcome then
   insert into public.lead_outcomes(request_id,outcome,changed_by) values(p_id,p_outcome,p_actor)
   on conflict(request_id) do update set outcome=excluded.outcome,changed_at=now(),changed_by=p_actor
   returning * into changed;
   insert into public.request_events(request_id,actor,event_type,details)
     values(p_id,p_actor,'lead_outcome_changed',jsonb_build_object('old_outcome',prior,'outcome',p_outcome));
   return jsonb_build_object('outcome',changed.outcome,'changed_at',changed.changed_at);
 end if;
 return jsonb_build_object('outcome',prior);
end $$;

create or replace function public.staff_report(p_actor uuid,p_from date,p_to date) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 if not exists(select 1 from public.staff_profiles where user_id=p_actor and active) then
   raise exception 'Forbidden' using errcode='42501';
 end if;
 if p_from is null or p_to is null or p_to<p_from or p_to-p_from>366 then
   raise exception 'Invalid report period' using errcode='22023';
 end if;
 with all_period as (
   select r.id,r.status,r.service_id,r.created_at,r.privacy_version,coalesce(o.outcome,'Open') outcome
   from public.service_requests r left join public.lead_outcomes o on o.request_id=r.id
   where r.created_at >= (p_from::timestamp at time zone 'UTC')
     and r.created_at < ((p_to+1)::timestamp at time zone 'UTC')
 ),
 period as (select * from all_period where privacy_version not in ('staff-test-v1','pilot-v1')),
 by_status as (select status label,count(*) count from period group by status),
 by_service as (
   select coalesce(s.name,'Consultation / other') label,count(*) count
   from period p left join public.services s on s.id=p.service_id group by 1
 ),
 monthly as (
   select to_char(date_trunc('month',created_at at time zone 'UTC'),'YYYY-MM') label,count(*) count
   from period group by 1
 ),
 jobs as (
   select j.status label,count(*) count from public.notification_outbox j join period p on p.id=j.request_id group by j.status
 )
 select jsonb_build_object(
   'from',p_from,'to',p_to,
   'total',(select count(*) from period),
   'converted',(select count(*) from period where outcome='Converted'),
   'qualified',(select count(*) from period where outcome='Qualified'),
   'lost',(select count(*) from period where outcome='Lost'),
   'open',(select count(*) from period where outcome='Open'),
   'test_count',(select count(*) from all_period where privacy_version in ('staff-test-v1','pilot-v1')),
   'by_status',coalesce((select jsonb_agg(to_jsonb(x) order by x.label) from by_status x),'[]'::jsonb),
   'by_service',coalesce((select jsonb_agg(to_jsonb(x) order by x.count desc,x.label) from by_service x),'[]'::jsonb),
   'monthly',coalesce((select jsonb_agg(to_jsonb(x) order by x.label) from monthly x),'[]'::jsonb),
   'notifications',coalesce((select jsonb_agg(to_jsonb(x) order by x.label) from jobs x),'[]'::jsonb)
 ) into result;
 return result;
end $$;
revoke execute on function public.set_lead_outcome(uuid,uuid,text),public.staff_report(uuid,date,date) from public,anon,authenticated;
grant execute on function public.set_lead_outcome(uuid,uuid,text),public.staff_report(uuid,date,date) to service_role;
commit;
