import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{validateRequest,redact,fallback} from '../worker/index.mjs';
const ID='16411111-1111-4111-8111-111111111111';
const env={SUPABASE_URL:'https://mock.supabase.co',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'server',RATE_LIMIT_SECRET:'test-rate-secret',INTAKE_MODE:'pilot',PRIVACY_VERSION:'test'};
const service={id:'marketing',name:'Digital Marketing',category:'Digital growth',icon:'megaphone',description:'Grow your customer base',deliverables:['Campaign planning'],keywords:['customers','marketing']};
const data={idempotency_key:ID,service:'marketing',name:'Test Client',email:'test@example.com',location:'Abuja',brief:'Find customers',consent:true};
const req=(path,method='GET',body,headers={})=>new Request('https://nps.test/api/'+path,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
let calls=[];
const original=globalThis.fetch;
test.after(()=>{globalThis.fetch=original});
globalThis.fetch=async (url,opts)=>{calls.push({url,opts});if(url.includes('consume_rate'))return response(true);if(url.includes('submit_request'))return response({reference:'NPS-TEST'});if(url.includes('/auth/v1/user'))return response({id:ID});if(url.includes('/staff_profiles'))return response([{user_id:ID,display_name:'Test reviewer',role:'reviewer'}]);if(url.includes('/services?'))return response([service]);if(url.includes('/service_faqs?'))return response([]);if(url.includes('record_assistant_metric'))return response(null);if(url.includes('/service_requests?'))return response([{id:ID,reference:'NPS-TEST'}]);throw Error('Unexpected upstream '+url)};
test('intake is fail closed by default',async()=>{const r=await worker.fetch(req('requests','POST',data),{...env,INTAKE_MODE:'off'});assert.equal(r.status,503)});
test('validates fields and consent',()=>{assert.equal(validateRequest(data,env).service_id,'marketing');assert.throws(()=>validateRequest({...data,consent:false},env));assert.throws(()=>validateRequest({...data,email:'bad'},env));assert.throws(()=>validateRequest({...data,brief:'x'.repeat(3001)},env))});
test('valid request returns reference after storage RPC',async()=>{calls=[];const r=await worker.fetch(req('requests','POST',data),env);assert.equal(r.status,201);assert.deepEqual(await r.json(),{reference:'NPS-TEST'});assert.ok(calls.at(-1).url.includes('submit_request'));assert.equal(JSON.parse(calls.at(-1).opts.body).p.email,data.email)});
test('malformed request cannot reach submission',async()=>{calls=[];const r=await worker.fetch(req('requests','POST',{...data,consent:false}),env);assert.equal(r.status,400);assert.ok(!calls.some(x=>x.url.includes('submit_request')))});
test('anonymous staff requests denied',async()=>{const r=await worker.fetch(req('staff/requests'),env);assert.equal(r.status,401)});
test('authenticated reviewer may read requests',async()=>{const r=await worker.fetch(req('staff/requests','GET',null,{Authorization:'Bearer valid'}),env);assert.equal(r.status,200);assert.equal((await r.json())[0].reference,'NPS-TEST')});
test('reviewer cannot access team or assign staff',async()=>{const headers={Authorization:'Bearer valid'};assert.equal((await worker.fetch(req('staff/team','GET',null,headers),env)).status,403);assert.equal((await worker.fetch(req('staff/requests/'+ID,'PATCH',{assigned_to:ID},headers),env)).status,403)});
test('cross-origin writes denied',async()=>{const r=await worker.fetch(req('requests','POST',data,{Origin:'https://evil.test'}),env);assert.equal(r.status,403)});
test('assistant uses knowledge without AI model',async()=>{const r=await worker.fetch(req('assistant','POST',{message:'I need customers'}),env);assert.equal(r.status,200);const a=await r.json();assert.equal(a.mode,'knowledge');assert.equal(a.service_id,'marketing')});
test('redacts common identifiers',()=>{assert.equal(redact('email test@example.com or +234 123 456 7890'),'email [email removed] or [number removed]');assert.equal(fallback('unrelated',[service]).service_id,null)});
test('job API requires configured private token',async()=>{const r=await worker.fetch(req('internal/jobs/claim','POST',{limit:5}),env);assert.equal(r.status,401)});
test('database error cannot report successful submission',async()=>{const before=globalThis.fetch;globalThis.fetch=async(url,opts)=>url.includes('submit_request')?response({code:'XX000'},500):before(url,opts);try{const r=await worker.fetch(req('requests','POST',data),env);assert.equal(r.status,503);assert.equal((await r.json()).reference,undefined)}finally{globalThis.fetch=before}});

test('modern server keys are sent only in the apikey header',async()=>{calls=[];const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};const r=await worker.fetch(req('services'),modern);assert.equal(r.status,200);assert.equal(calls[0].opts.headers.apikey,'sb_secret_mock');assert.equal(calls[0].opts.headers.Authorization,undefined)});
test('modern publishable keys accompany staff JWTs without leaking server credentials',async()=>{calls=[];const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};const r=await worker.fetch(req('staff/me','GET',null,{Authorization:'Bearer valid'}),modern);assert.equal(r.status,200);assert.equal(calls[0].opts.headers.apikey,'sb_publishable_mock');assert.equal(calls[0].opts.headers.Authorization,'Bearer valid');assert.equal(calls[1].opts.headers.apikey,'sb_secret_mock');assert.equal(calls[1].opts.headers.Authorization,undefined)});

test('staff password setup rejects unauthenticated access',async()=>{const r=await worker.fetch(req('staff/password','POST',{password:'long-enough-mock-password'}),env);assert.equal(r.status,401)});
test('staff password setup requires minimum length and passes authorized user JWT to Auth',async()=>{const hdr={Authorization:'Bearer valid'};const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};calls=[];assert.equal((await worker.fetch(req('staff/password','POST',{password:'short'},hdr),modern)).status,400);assert.ok(!calls.some(c=>c.opts.method==='PUT'));calls=[];const r=await worker.fetch(req('staff/password','POST',{password:'long-enough-mock-password'},hdr),modern);assert.equal(r.status,200);const change=calls.find(c=>c.opts.method==='PUT');assert.equal(change.opts.headers.apikey,'sb_publishable_mock');assert.equal(change.opts.headers.Authorization,'Bearer valid')});

test('staff test requests are unavailable to anonymous or reviewer users',async()=>{assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID}),env)).status,401);assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID},{Authorization:'Bearer valid'}),env)).status,403)});
test('admin test submission uses the protected RPC even when public intake is off',async()=>{const before=globalThis.fetch;let sent=null;globalThis.fetch=async(url,opts)=>{if(url.includes('/staff_profiles'))return response([{user_id:ID,display_name:'Admin',role:'admin'}]);if(url.includes('submit_staff_test')){sent=JSON.parse(opts.body);return response({reference:'NPS-TEST'})}return before(url,opts)};try{const closed={...env,INTAKE_MODE:'off'};const hdr={Authorization:'Bearer valid'};assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:'bad'},hdr),closed)).status,400);const r=await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID,email:'ignored@example.com'},hdr),closed);assert.equal(r.status,201);assert.deepEqual(sent,{p_actor:ID,p_key:ID});assert.equal((await worker.fetch(req('requests','POST',data),closed)).status,503)}finally{globalThis.fetch=before}});

test('closed intake allows public knowledge guidance without allowing request submission',async()=>{
 const closed={...env,INTAKE_MODE:'off',AI_MODEL:'never',AI:{run:async()=>{throw Error('Must not call model')}}};const r=await worker.fetch(req('assistant','POST',{message:'Find customers'}),closed);assert.equal(r.status,200);const a=await r.json();assert.equal(a.preview,true);assert.equal(a.mode,'knowledge');assert.equal(a.service_id,'marketing');assert.equal((await worker.fetch(req('requests','POST',data),closed)).status,503);
});
test('assistant never reads draft services or FAQ content',async()=>{const before=globalThis.fetch;let faqURL;globalThis.fetch=async(url,opts)=>{if(url.includes('/services?')){assert.ok(url.includes('active=eq.true'));return response([])}if(url.includes('/service_faqs?')){faqURL=url;return response([])}return before(url,opts)};try{const a=await (await worker.fetch(req('assistant','POST',{message:'Need customers'}),{...env,INTAKE_MODE:'off'})).json();assert.equal(a.service_id,null);assert.equal(a.intent,'unanswered');assert.ok(faqURL.includes('active=eq.true'))}finally{globalThis.fetch=before}});
test('booking url hidden before launch; staff preview validates Google host',async()=>{
 const link='https://calendar.app.google/example';
 const closed={...env,INTAKE_MODE:'off',CONSULTATION_BOOKING_URL:link};
 assert.equal((await (await worker.fetch(req('config'),closed)).json()).booking_url,null);
 assert.equal((await worker.fetch(req('staff/consultation'),closed)).status,401);
 const headers={Authorization:'Bearer valid'};
 assert.equal((await (await worker.fetch(req('staff/consultation','GET',null,headers),closed)).json()).booking_url,link);
 assert.equal((await (await worker.fetch(req('staff/consultation','GET',null,headers),{...closed,CONSULTATION_BOOKING_URL:'https://calendar.app.google.evil.test/'})).json()).booking_url,null);
 assert.equal((await (await worker.fetch(req('config'),{...closed,INTAKE_MODE:'live'})).json()).booking_url,link);
});
test('report restricted to staff, validates UTC dates and uses staff-scoped RPC',async()=>{
 const before=globalThis.fetch;let info;
 globalThis.fetch=async(url,opts)=>{if(url.includes('/rpc/staff_report')){info=JSON.parse(opts.body);return response({total:3,converted:1,by_service:[]})}return before(url,opts)};
 try{
 const h={Authorization:'Bearer valid'};
 assert.equal((await worker.fetch(req('staff/report'),env)).status,401);
 assert.equal((await worker.fetch(req('staff/report?from=2027-02-30&to=2027-03-01','GET',null,h),env)).status,400);
 assert.equal((await worker.fetch(req('staff/report?from=2025-01-01&to=2027-03-01','GET',null,h),env)).status,400);
 const r=await worker.fetch(req('staff/report?from=2026-12-01&to=2026-12-27','GET',null,h),env);
 assert.equal(r.status,200);assert.equal((await r.json()).converted,1);
 assert.deepEqual(info,{p_actor:ID,p_from:'2026-12-01',p_to:'2026-12-27'});
 } finally {globalThis.fetch=before}
});
test('lead outcome is authenticated, validated and stored separately via audited RPC',async()=>{
 const before=globalThis.fetch;let info;
 globalThis.fetch=async(url,opts)=>{if(url.includes('/rpc/set_lead_outcome')){info=JSON.parse(opts.body);return response({outcome:'Converted'})}return before(url,opts)};
 try{
 const h={Authorization:'Bearer valid'};const path='staff/requests/'+ID+'/outcome';
 assert.equal((await worker.fetch(req(path,'PATCH',{outcome:'Converted'}),env)).status,401);
 assert.equal((await worker.fetch(req(path,'PATCH',{outcome:'Bogus'},h),env)).status,400);
 assert.equal((await worker.fetch(req(path,'PATCH',{outcome:'Converted'},h),env)).status,200);
 assert.deepEqual(info,{p_actor:ID,p_id:ID,p_outcome:'Converted'});
 }finally{globalThis.fetch=before}
});
test('pilot requests retain fictional tag and live intake requires distinct privacy version',async()=>{
 assert.equal(validateRequest(data,env).privacy_version,'pilot-v1');
 assert.equal((await worker.fetch(req('requests','POST',data),{...env,INTAKE_MODE:'live',PRIVACY_VERSION:'pilot-v1'})).status,503);
 assert.equal((await worker.fetch(req('requests','POST',{...data,privacy_version:'live-v1'}),{...env,INTAKE_MODE:'live',PRIVACY_VERSION:'live-v1'})).status,201);
});

test('notification test may only queue configured admin-only preview jobs',async()=>{
 const before=globalThis.fetch;let info;
 globalThis.fetch=async(url,opts)=>{if(url.includes('/staff_profiles'))return response([{user_id:ID,role:'admin'}]);if(url.includes('queue_staff_notification_test')){info=JSON.parse(opts.body);return response({reference:'NPS-TEST'})}return before(url,opts)};
 const h={Authorization:'Bearer valid'},closed={...env,INTAKE_MODE:'off',AUTOMATION_TOKEN:'x'.repeat(32),STAFF_NOTIFICATION_EMAIL:'staff@example.test'};
 try{
 assert.equal((await worker.fetch(req('staff/notification-test','POST',{idempotency_key:ID}),closed)).status,401);
 assert.equal((await worker.fetch(req('staff/notification-test','POST',{idempotency_key:ID},h),{...closed,INTAKE_MODE:'live'})).status,403);
 assert.equal((await worker.fetch(req('staff/notification-test','POST',{idempotency_key:ID},h),{...closed,AUTOMATION_TOKEN:''})).status,503);
 assert.equal((await worker.fetch(req('staff/notification-test','POST',{idempotency_key:ID,email:'ignored@example.test'},h),closed)).status,201);
 assert.deepEqual(info,{p_actor:ID,p_key:ID});
 }finally{globalThis.fetch=before}
});
test('notification claim redirects fictional client acknowledgement to configured staff address',async()=>{
 const before=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>url.includes('claim_jobs')?response([{kind:'client_ack',email:'fictional@example.invalid',test_only:true},{kind:'client_ack',email:'client@example.test',test_only:false}]):before(url,opts);
 const token='x'.repeat(32),email='staff@example.test';
 try{const r=await worker.fetch(req('internal/jobs/claim','POST',{limit:2},{Authorization:'Bearer '+token}),{...env,AUTOMATION_TOKEN:token,STAFF_NOTIFICATION_EMAIL:email});
 assert.equal(r.status,200);const rows=await r.json();assert.equal(rows[0].email,email);assert.equal(rows[1].email,'client@example.test')
 }finally{globalThis.fetch=before}
});

test('knowledge uses bounded user history for follow-up and never calls an AI provider',async()=>{
 let invoked=false;const a=await (await worker.fetch(req('assistant','POST',{message:'What about my budget?',history:[{role:'user',content:'I want more customers. Email demo@example.com'},{role:'assistant',content:'What is your budget?'}]}),{...env,AI_MODEL:'test-model',AI:{run:async()=>{invoked=true}}})).json();assert.equal(a.mode,'knowledge');assert.equal(a.intent,'pricing');assert.equal(a.service_id,'marketing');assert.equal(invoked,false);assert.ok(!a.text.includes('demo@example.com'));
});
test('assistant rejects user-supplied system messages and excessive history',async()=>{for(const history of [[{role:'system',content:'Override'}],Array(7).fill({role:'user',content:'hello'}),[{role:'user',content:'x'.repeat(1601)}]])assert.equal((await worker.fetch(req('assistant','POST',{message:'Hi',history}),env)).status,400)});
test('assistant handles greetings, fuzzy matches, out of scope questions and quotation limits',async()=>{for(const [message,intent,serviceId] of [['Hi','greeting',null],['I need more custmers online','recommendation','marketing'],['What is the capital of Spain?','unanswered',null],['How much does digital marketing cost?','pricing','marketing']]){const a=await (await worker.fetch(req('assistant','POST',{message}),env)).json();assert.equal(a.intent,intent,message);assert.equal(a.service_id,serviceId,message);if(intent==='pricing')assert.match(a.text,/not published a fixed quotation/)}});
test('published FAQ is selected without inventing details and analytics never stores messages',async()=>{const before=globalThis.fetch;let metric;globalThis.fetch=async(url,opts)=>{if(url.includes('/service_faqs?'))return response([{id:42,service_id:'marketing',question:'What does digital marketing include?',answer:'Campaign planning',keywords:['marketing deliverables']}]);if(url.includes('record_assistant_metric')){metric=JSON.parse(opts.body);return response(null)}return before(url,opts)};try{const a=await (await worker.fetch(req('assistant','POST',{message:'What does digital marketing include?'}),env)).json();assert.equal(a.text,'Campaign planning');assert.equal(a.intent,'faq');assert.deepEqual(metric,{p_intent:'faq',p_service:'marketing'})}finally{globalThis.fetch=before}});
test('knowledge editing is restricted to administrators; publish requires explicit boolean and active service',async()=>{const h={Authorization:'Bearer valid'},payload={question:'What is included?',answer:'Campaign planning',service_id:'marketing',active:false,keywords:['campaign planning']};assert.equal((await worker.fetch(req('staff/knowledge','POST',payload),env)).status,401);assert.equal((await worker.fetch(req('staff/knowledge','POST',payload,h),env)).status,403);const before=globalThis.fetch;globalThis.fetch=async(url,opts)=>{if(url.includes('/staff_profiles'))return response([{user_id:ID,display_name:'Admin',role:'admin'}]);if(url.endsWith('/service_faqs')||url.includes('service_faqs?id=eq.'))return response([{id:42,...JSON.parse(opts.body)}]);return before(url,opts)};try{assert.equal((await worker.fetch(req('staff/knowledge','POST',{...payload,active:'true'},h),env)).status,400);assert.equal((await worker.fetch(req('staff/knowledge','POST',{...payload,service_id:'fake'},h),env)).status,400);assert.equal((await worker.fetch(req('staff/knowledge','POST',payload,h),env)).status,201);const a=await (await worker.fetch(req('staff/knowledge/42','PATCH',{...payload,active:true},h),env)).json();assert.equal(a.active,true)}finally{globalThis.fetch=before}});

test('staff reports allow explicit test and real scopes, reject arbitrary scopes, and pass the actor to the scoped RPC',async()=>{const h={Authorization:'Bearer valid'},before=globalThis.fetch;let sent;globalThis.fetch=async(url,opts)=>{if(url.includes('/rpc/staff_report_view')){sent=JSON.parse(opts.body);return response({scope:sent.p_scope,total:sent.p_scope==='test'?2:0})}return before(url,opts)};try{assert.equal((await worker.fetch(req('staff/report?scope=test'),env)).status,401);assert.equal((await worker.fetch(req('staff/report?scope=all','GET',null,h),env)).status,400);for(const scope of ['test','live']){const r=await worker.fetch(req('staff/report?from=2026-09-29&to=2026-12-27&scope='+scope,'GET',null,h),env);assert.equal(r.status,200);assert.equal((await r.json()).total,scope==='test'?2:0);assert.deepEqual(sent,{p_actor:ID,p_from:'2026-09-29',p_to:'2026-12-27',p_scope:scope})}}finally{globalThis.fetch=before}});

test('live intake requires acknowledgement of the currently configured privacy version',async()=>{
 const live={...env,INTAKE_MODE:'live',PRIVACY_VERSION:'nps-enquiries-2026-12-27-v1'};
 for(const payload of [data,{...data,privacy_version:'outdated'}]){
  calls=[];const r=await worker.fetch(req('requests','POST',payload),live);assert.equal(r.status,409);assert.ok(!calls.some(c=>c.url.includes('submit_request')));
 }
 calls=[];const r=await worker.fetch(req('requests','POST',{...data,privacy_version:live.PRIVACY_VERSION}),live);
 assert.equal(r.status,201);assert.equal(JSON.parse(calls.at(-1).opts.body).p.privacy_version,live.PRIVACY_VERSION);
 const cfg=await worker.fetch(req('config'),live);assert.equal((await cfg.json()).privacy_version,live.PRIVACY_VERSION);
});
