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
globalThis.fetch=async (url,opts)=>{calls.push({url,opts});if(url.includes('consume_rate'))return response(true);if(url.includes('submit_request'))return response({reference:'NPS-TEST'});if(url.includes('/auth/v1/user'))return response({id:ID});if(url.includes('/staff_profiles'))return response([{user_id:ID,display_name:'Test reviewer',role:'reviewer'}]);if(url.includes('/services?'))return response([service]);if(url.includes('/service_requests?'))return response([{id:ID,reference:'NPS-TEST'}]);throw Error('Unexpected upstream '+url)};
test('intake is fail closed by default',async()=>{const r=await worker.fetch(req('requests','POST',data),{...env,INTAKE_MODE:'off'});assert.equal(r.status,503)});
test('validates fields and consent',()=>{assert.equal(validateRequest(data,env).service_id,'marketing');assert.throws(()=>validateRequest({...data,consent:false},env));assert.throws(()=>validateRequest({...data,email:'bad'},env));assert.throws(()=>validateRequest({...data,brief:'x'.repeat(3001)},env))});
test('valid request returns reference after storage RPC',async()=>{calls=[];const r=await worker.fetch(req('requests','POST',data),env);assert.equal(r.status,201);assert.deepEqual(await r.json(),{reference:'NPS-TEST'});assert.ok(calls.at(-1).url.includes('submit_request'));assert.equal(JSON.parse(calls.at(-1).opts.body).p.email,data.email)});
test('malformed request cannot reach submission',async()=>{calls=[];const r=await worker.fetch(req('requests','POST',{...data,consent:false}),env);assert.equal(r.status,400);assert.ok(!calls.some(x=>x.url.includes('submit_request')))});
test('anonymous staff requests denied',async()=>{const r=await worker.fetch(req('staff/requests'),env);assert.equal(r.status,401)});
test('authenticated reviewer may read requests',async()=>{const r=await worker.fetch(req('staff/requests','GET',null,{Authorization:'Bearer valid'}),env);assert.equal(r.status,200);assert.equal((await r.json())[0].reference,'NPS-TEST')});
test('reviewer cannot access team or assign staff',async()=>{const headers={Authorization:'Bearer valid'};assert.equal((await worker.fetch(req('staff/team','GET',null,headers),env)).status,403);assert.equal((await worker.fetch(req('staff/requests/'+ID,'PATCH',{assigned_to:ID},headers),env)).status,403)});
test('cross-origin writes denied',async()=>{const r=await worker.fetch(req('requests','POST',data,{Origin:'https://evil.test'}),env);assert.equal(r.status,403)});
test('assistant falls back without AI model',async()=>{const r=await worker.fetch(req('assistant','POST',{message:'I need customers'}),env);assert.equal(r.status,200);const a=await r.json();assert.equal(a.mode,'fallback');assert.equal(a.service_id,'marketing')});
test('redacts common identifiers',()=>{assert.equal(redact('email test@example.com or +234 123 456 7890'),'email [email removed] or [number removed]');assert.equal(fallback('unrelated',[service]).service_id,null)});
test('job API requires configured private token',async()=>{const r=await worker.fetch(req('internal/jobs/claim','POST',{limit:5}),env);assert.equal(r.status,401)});
test('database error cannot report successful submission',async()=>{const before=globalThis.fetch;globalThis.fetch=async(url,opts)=>url.includes('submit_request')?response({code:'XX000'},500):before(url,opts);try{const r=await worker.fetch(req('requests','POST',data),env);assert.equal(r.status,503);assert.equal((await r.json()).reference,undefined)}finally{globalThis.fetch=before}});

test('modern server keys are sent only in the apikey header',async()=>{calls=[];const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};const r=await worker.fetch(req('services'),modern);assert.equal(r.status,200);assert.equal(calls[0].opts.headers.apikey,'sb_secret_mock');assert.equal(calls[0].opts.headers.Authorization,undefined)});
test('modern publishable keys accompany staff JWTs without leaking server credentials',async()=>{calls=[];const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};const r=await worker.fetch(req('staff/me','GET',null,{Authorization:'Bearer valid'}),modern);assert.equal(r.status,200);assert.equal(calls[0].opts.headers.apikey,'sb_publishable_mock');assert.equal(calls[0].opts.headers.Authorization,'Bearer valid');assert.equal(calls[1].opts.headers.apikey,'sb_secret_mock');assert.equal(calls[1].opts.headers.Authorization,undefined)});

test('staff password setup rejects unauthenticated access',async()=>{const r=await worker.fetch(req('staff/password','POST',{password:'long-enough-mock-password'}),env);assert.equal(r.status,401)});
test('staff password setup requires minimum length and passes authorized user JWT to Auth',async()=>{const hdr={Authorization:'Bearer valid'};const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_mock',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock'};calls=[];assert.equal((await worker.fetch(req('staff/password','POST',{password:'short'},hdr),modern)).status,400);assert.ok(!calls.some(c=>c.opts.method==='PUT'));calls=[];const r=await worker.fetch(req('staff/password','POST',{password:'long-enough-mock-password'},hdr),modern);assert.equal(r.status,200);const change=calls.find(c=>c.opts.method==='PUT');assert.equal(change.opts.headers.apikey,'sb_publishable_mock');assert.equal(change.opts.headers.Authorization,'Bearer valid')});

test('staff test requests are unavailable to anonymous or reviewer users',async()=>{assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID}),env)).status,401);assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID},{Authorization:'Bearer valid'}),env)).status,403)});
test('admin test submission uses the protected RPC even when public intake is off',async()=>{const before=globalThis.fetch;let sent=null;globalThis.fetch=async(url,opts)=>{if(url.includes('/staff_profiles'))return response([{user_id:ID,display_name:'Admin',role:'admin'}]);if(url.includes('submit_staff_test')){sent=JSON.parse(opts.body);return response({reference:'NPS-TEST'})}return before(url,opts)};try{const closed={...env,INTAKE_MODE:'off'};const hdr={Authorization:'Bearer valid'};assert.equal((await worker.fetch(req('staff/test-request','POST',{idempotency_key:'bad'},hdr),closed)).status,400);const r=await worker.fetch(req('staff/test-request','POST',{idempotency_key:ID,email:'ignored@example.com'},hdr),closed);assert.equal(r.status,201);assert.deepEqual(sent,{p_actor:ID,p_key:ID});assert.equal((await worker.fetch(req('requests','POST',data),closed)).status,503)}finally{globalThis.fetch=before}});

test('closed intake permits assistant only for active staff; public submission stays closed',async()=>{
 const closed={...env,INTAKE_MODE:'off'};
 assert.equal((await worker.fetch(req('assistant','POST',{message:'Find customers'}),closed)).status,401);
 const headers={Authorization:'Bearer valid'};
 const r=await worker.fetch(req('assistant','POST',{message:'Find customers'},headers),closed);
 assert.equal(r.status,200);
 const a=await r.json();assert.equal(a.preview,true);assert.equal(a.mode,'fallback');
 assert.equal((await worker.fetch(req('requests','POST',data,headers),closed)).status,503);
});
test('private preview may use draft catalogue, never public guidance',async()=>{
 const before=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>url.includes('/services?')?response(url.includes('active=eq.true')?[]:[service]):before(url,opts);
 try{
 const closed={...env,INTAKE_MODE:'off'};
 const r=await worker.fetch(req('assistant','POST',{message:'Need customers'},{Authorization:'Bearer valid'}),closed);
 const a=await r.json();assert.equal(a.draft,true);assert.equal(a.service_id,'marketing');
 const publicResult=await worker.fetch(req('assistant','POST',{message:'Need customers'}),env);
 const b=await publicResult.json();assert.equal(b.draft,false);assert.equal(b.service_id,null);
 }finally{globalThis.fetch=before}
});
test('configured AI returns an explicitly identified valid model response',async()=>{
 const before=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>url.includes('/service_faqs?')?response([]):before(url,opts);
 let called=false;
 try{
 const r=await worker.fetch(req('assistant','POST',{message:'Need customers'}),{...env,AI_MODEL:'test-model',AI:{run:async(model,p)=>{called=true;assert.equal(model,'test-model');assert.equal(p.messages[1].content,'Need customers');return {response:JSON.stringify({text:'Consider digital marketing.',service_id:'marketing'})}}}});
 const a=await r.json();assert.ok(called);assert.equal(a.mode,'ai');assert.equal(a.service_id,'marketing');
 }finally{globalThis.fetch=before}
});
