-- Staff-only exercise of the real submission path; no real contact data or email delivery.
create or replace function public.submit_staff_test(p_actor uuid, p_key uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb; rid uuid;
begin
 if not exists(select 1 from public.staff_profiles where user_id=p_actor and active and role='admin') then
   raise exception 'Administrator access required' using errcode='42501';
 end if;
 if p_key is null then raise exception 'Invalid request key' using errcode='22023'; end if;
 result := public.submit_request(jsonb_build_object(
   'idempotency_key',p_key,'service_id','marketing','name','TEST ONLY — Fictional client',
   'organisation','NPS internal pilot','email','nps-pilot@example.invalid','phone','',
   'location','Abuja, Nigeria (fictional)','budget','Not decided','timeline','Not decided',
   'brief','Internal pilot: verify request review, assignment, notes and status changes. No real customer or contact information.',
   'privacy_version','staff-test-v1'));
 select id into rid from public.service_requests where idempotency_key=p_key and privacy_version='staff-test-v1';
 if rid is null then raise exception 'Test request missing' using errcode='P0002'; end if;
 -- The ordinary submission creates two jobs; suppress both in this same transaction.
 -- The job claimer only sees committed pending jobs, so a test cannot send email.
 update public.notification_outbox set status='failed',last_error='Suppressed: internal fictional test, no email sent'
 where request_id=rid and status='pending';
 if not exists(select 1 from public.request_events where request_id=rid and event_type='staff_test_created') then
   insert into public.request_events(request_id,actor,event_type,details)
   values(rid,p_actor,'staff_test_created',jsonb_build_object('test_only',true,'notifications_suppressed',true));
 end if;
 return result;
end $$;
revoke execute on function public.submit_staff_test(uuid,uuid) from public,anon,authenticated;
grant execute on function public.submit_staff_test(uuid,uuid) to service_role;
