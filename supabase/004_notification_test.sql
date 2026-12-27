-- Controlled, admin-only test of both notification types. Both are routed to the
-- configured staff test recipient by the Worker, never to the fictional address.
begin;
create or replace function public.queue_staff_notification_test(p_actor uuid,p_key uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare rid uuid; ref text;
begin
 if not exists(select 1 from public.staff_profiles where user_id=p_actor and active and role='admin') then
   raise exception 'Administrator access required' using errcode='42501';
 end if;
 if p_key is null then raise exception 'Invalid request key' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_key::text,0));
 select id,reference into rid,ref from public.service_requests where idempotency_key=p_key;
 if rid is null then
   perform public.submit_staff_test(p_actor,p_key);
   select id,reference into rid,ref from public.service_requests where idempotency_key=p_key;
 end if;
 if not exists(select 1 from public.service_requests where id=rid and privacy_version='staff-test-v1') then
   raise exception 'Invalid notification test' using errcode='22023';
 end if;
 if not exists(select 1 from public.request_events where request_id=rid and event_type='notification_test_queued') then
   update public.notification_outbox set status='pending',next_attempt_at=now(),last_error=null
   where request_id=rid and status='failed' and attempts=0
     and last_error='Suppressed: internal fictional test, no email sent';
   insert into public.request_events(request_id,actor,event_type,details)
     values(rid,p_actor,'notification_test_queued',jsonb_build_object('test_only',true));
 end if;
 return jsonb_build_object('reference',ref);
end $$;
-- Preserve normal claim semantics and expose the test marker to the server only.
create or replace function public.claim_jobs(p_limit integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 update public.notification_outbox set status='uncertain',last_error='Send lease expired'
 where status='sending' and claimed_until<now();
 with due as (
  select id from public.notification_outbox where status='pending' and next_attempt_at<=now()
  order by next_attempt_at limit least(greatest(p_limit,1),10) for update skip locked
 ), claimed as (
  update public.notification_outbox j set status='sending',attempts=attempts+1,
    claim_token=gen_random_uuid(),claimed_until=now()+interval '10 minutes'
  from due where j.id=due.id returning j.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'token',c.claim_token,'kind',c.kind,
 'reference',r.reference,'email',case when c.kind='client_ack' then r.email else null end,
 'service_id',r.service_id,'test_only',r.privacy_version in ('staff-test-v1','pilot-v1'))),'[]'::jsonb)
 into result from claimed c join public.service_requests r on r.id=c.request_id;
 return result;
end $$;
revoke execute on function public.queue_staff_notification_test(uuid,uuid),public.claim_jobs(integer) from public,anon,authenticated;
grant execute on function public.queue_staff_notification_test(uuid,uuid),public.claim_jobs(integer) to service_role;
commit;
