-- Separate live and fictional request reporting; assistant totals are never treated as leads.
begin;
create or replace function public.staff_report_view(p_actor uuid,p_from date,p_to date,p_scope text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb; actor_role text;
begin
 select role into actor_role from public.staff_profiles where user_id=p_actor and active;
 if actor_role is null then
   raise exception 'Forbidden' using errcode='42501';
 end if;
 if p_scope not in ('live','test') or p_scope is null then
   raise exception 'Invalid report scope' using errcode='22023';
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
 period as (select * from all_period where (p_scope='test')=(privacy_version in ('staff-test-v1','pilot-v1'))),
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
   'from',p_from,'to',p_to,'scope',p_scope,
   'live_count',(select count(*) from all_period where privacy_version not in ('staff-test-v1','pilot-v1')),
   'assistant_activity',case when actor_role='admin' then (select jsonb_build_object('messages',coalesce(sum(hits),0),'unanswered',coalesce(sum(hits) filter(where intent='unanswered'),0),'recommendations',coalesce(sum(hits) filter(where intent='recommendation'),0)) from public.assistant_metrics where day between p_from and p_to) else null end,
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
revoke execute on function public.staff_report_view(uuid,date,date,text) from public,anon,authenticated;
grant execute on function public.staff_report_view(uuid,date,date,text) to service_role;
commit;
