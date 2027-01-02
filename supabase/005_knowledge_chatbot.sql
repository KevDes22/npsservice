begin;
alter table public.service_faqs add column if not exists keywords text[] not null default '{}';
create table if not exists public.assistant_metrics (
  day date not null default (now() at time zone 'UTC')::date,
  intent text not null check (intent in ('greeting','faq','pricing','consultation','intake','timeline','catalogue','recommendation','followup','unanswered')),
  service_key text not null default '',
  hits bigint not null default 0 check(hits>=0),
  primary key(day,intent,service_key)
);
alter table public.assistant_metrics enable row level security;
revoke all on public.assistant_metrics from public,anon,authenticated;
grant select,insert,update on public.assistant_metrics to service_role;
create or replace function public.record_assistant_metric(p_intent text,p_service text) returns void
language sql security invoker set search_path='' as $$
 insert into public.assistant_metrics(intent,service_key,hits) values(p_intent,coalesce(p_service,''),1)
 on conflict(day,intent,service_key) do update set hits=public.assistant_metrics.hits+1;
$$;
revoke execute on function public.record_assistant_metric(text,text) from public,anon,authenticated;
grant execute on function public.record_assistant_metric(text,text) to service_role;
-- Draft examples for NPS management review. Existing catalogue entries remain unchanged.
insert into public.service_faqs(service_id,question,answer,keywords,active)
select v.service_id,v.question,v.answer,v.keywords,false from (values
 (null::text,'What services does NPS offer?','NPS provides content writing, digital marketing, website optimisation, social media management, business strategy and planning, brand development and digital consultancy.',array['services offered','what services']),
 ('marketing','What is included in digital marketing?','Digital Marketing includes campaign planning, audience and channel recommendations, and lead generation strategy.',array['marketing deliverables','marketing included']),
 ('website','Can NPS improve my existing website?','Website Optimisation includes a performance and usability review, SEO recommendations and a conversion improvement plan.',array['existing website','website improvement']),
 ('social','What does social media management include?','Social Media Management includes a content calendar, content creation and channel strategy, and performance review.',array['social media deliverables','manage social media']),
 ('strategy','Can NPS help me develop a business plan?','Business Strategy & Planning includes business development planning, market and opportunity review, and an implementation roadmap.',array['business plan support','develop business plan']),
 ('brand','Can NPS help improve my brand?','Brand Development includes brand positioning, messaging and brand voice, and digital identity recommendations.',array['brand identity help','improve brand']),
 ('content','What type of content can NPS create?','Content Writing includes blog and article writing, website copywriting, product descriptions, press releases and social media content.',array['writing services','content types']),
 ('consulting','How can digital consultancy help my company?','Digital Consultancy covers digital needs assessment, technology and process recommendations, and a consultation and action plan.',array['technology advice','digital consulting'])
) v(service_id,question,answer,keywords) where not exists (select 1 from public.service_faqs f where lower(f.question)=lower(v.question));
commit;
