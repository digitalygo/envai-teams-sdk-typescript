import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { EnvaiClient, HumanSessionClient, PublicCallbackClient, InternalServiceClient, BillingServiceClient, allOperations, extendedOperations, operations, ProtocolError } from '../dist/index.js';
const spec=JSON.parse(readFileSync(new URL('../contracts/openapi.json',import.meta.url),'utf8'));
const resolve=s=>s?.$ref?resolve(s.$ref.slice(2).split('/').reduce((a,k)=>a[k],spec)):s;
const canonical=Object.entries(spec.paths).flatMap(([path,item])=>Object.entries(item).filter(([,op])=>op.operationId).map(([method,op])=>({path,item,method:method.toUpperCase(),op})));
const rows=canonical.filter(row=>extendedOperations[row.op.operationId]);
const ulid='01ARZ3NDEKTSV4RRFFQ69G5FAV';
const projectId='prj_'+ulid;
const secret='synthetic-billing-key-only-for-offline-fixture';
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const hmac=fields=>createHmac('sha256',secret).update(fields.join('\n')).digest('hex');
function signer({method,path,bodySha256}) { const audience='envai-billing',timestamp=String(Math.floor(Date.now()/1000)),nonce=randomBytes(16).toString('hex');return {audience,timestamp,nonce,signature:hmac([audience,timestamp,nonce,method,path,bodySha256])}; }
function sample(raw, key='',depth=0) {
 const s=resolve(raw)??{};
 if(depth>30)throw Error('recursive fixture '+key);
 if(Object.hasOwn(s,'const'))return s.const;
 if(s.enum)return s.enum[0];
 if(s.oneOf||s.anyOf){const branch=(s.oneOf??s.anyOf)[0];const b=resolve(branch);return sample({...s,oneOf:undefined,anyOf:undefined,...b,required:[...new Set([...(s.required??[]),...(b.required??[])])],properties:{...s.properties,...b.properties}},key,depth+1);}
 if(s.allOf){return Object.assign({},...s.allOf.map(x=>sample(x,key,depth+1)),sample({...s,allOf:undefined},key,depth+1));}
 let type=Array.isArray(s.type)?s.type.find(x=>x!=='null'):s.type;
 if(type==='object'||s.properties){const o=Object.fromEntries((s.required??[]).map(k=>[k,sample(s.properties?.[k],k,depth+1)]));return o;}
 if(type==='array'){return Array.from({length:s.minItems??0},()=>sample(s.items,key,depth+1));}
 if(type==='integer'||type==='number')return s.minimum??(s.exclusiveMinimum!==undefined?s.exclusiveMinimum+1:0);
 if(type==='boolean')return false;
 if(type==='null')return null;
 if(s.format==='binary')return new File(['synthetic bytes'],'fixture.txt');
 if(s.example!==undefined)return s.example;
 if(s.examples?.length)return s.examples[0];
 if(s.default!==undefined)return s.default;
 if(s.format==='date-time')return '2026-01-02T03:04:05Z';
 if(s.format==='date')return '2026-01-02';
 if(s.format==='email')return 'fixture@example.test';
 if(s.format==='uri'||s.format==='url')return 'https://example.test/fixture';
 if(s.format==='uuid')return '00000000-0000-4000-8000-000000000001';
 if(s.pattern){
  const prefix=s.pattern.match(/^\^([a-z]+)_/i)?.[1];
  const options=[prefix&&prefix+'_'+ulid,projectId,'0','1','0.00','1.00','0.000000000000','08:30','USD','EUR','fixture','application/json','a'.repeat(64),'a'.repeat(40),'a'.repeat(32),'0'.repeat(64),'0'.repeat(40),'0'.repeat(32),'fixture_example','/fixture','sha256:'+'a'.repeat(64),'fixture@example.test'];
  const valid=options.find(v=>typeof v==='string'&&new RegExp(s.pattern).test(v)&&v.length>=(s.minLength??0)&&v.length<=(s.maxLength??Infinity));
  if(valid!==undefined)return valid;
  throw Error('unhandled pattern '+key+' '+s.pattern);
 }
 return 'x'.repeat(Math.max(s.minLength??1,1));
}
function paramsFor(row,meta){
 const params={};
 for(const raw of [...(row.item.parameters??[]),...(row.op.parameters??[])]){
  const p=resolve(raw);
  if(p.in==='header'&&(meta.auth==='billing'||p.name==='X-Envai-Contract-Version'))continue;
  if(p.required||p.name==='X-Envai-Project-Id')params[p.name]=p.name==='X-Envai-Project-Id'?projectId:sample(p.schema,p.name);
 }
 const rb=resolve(row.op.requestBody);
 if(rb?.required){const schema=Object.values(rb.content)[0].schema;const data=sample(schema,'body');params.body=['receiveStripeBillingWebhook','handleProviderWebhook'].includes(meta.id)?new TextEncoder().encode(JSON.stringify(data)):data;}
 if(meta.id==='handleProviderWebhook') {params.body=new TextEncoder().encode('{"fixture":true}');params['webhook-id']='wh_fixture';params['webhook-timestamp']='1700000000';params['webhook-signature']='fixture';}
 return params;
}
function responseFor(row){const [status,raw]=Object.entries(row.op.responses).find(([s])=>/^2\d\d$/.test(s));const response=resolve(raw);const schema=response.content?.['application/json']?.schema;return {status:Number(status),mime:Object.keys(response.content??{})[0],value:schema?sample(schema,'response'):undefined};}
function createClients(baseUrl,fetch){const state={cookies:[],cookie:'session=synthetic',csrf:'csrf-synthetic'};const options={baseUrl,fetch};return {state,clients:{human:new HumanSessionClient({...options,session:{origin:new URL(baseUrl).origin,cookie:()=>state.cookie,csrfToken:()=>state.csrf,acceptSetCookies:v=>state.cookies.push(...v)}}),callback:new PublicCallbackClient(options),internal:new InternalServiceClient({...options,serviceBearer:'synthetic-internal-only'}),billing:new BillingServiceClient({...options,sign:signer})}};}

test('all 150 canonical operations exist, with distinct typed client scopes',()=>{
 assert.equal(canonical.length,152);assert.deepEqual(Object.keys(allOperations).sort(),canonical.map(row=>row.op.operationId).sort());assert.equal(Object.keys(operations).length,95);
 const manifest=JSON.parse(readFileSync(new URL('../contracts/manifest.json',import.meta.url),'utf8'));assert.equal(manifest.fullOperationCount,152);assert.equal(manifest.extendedOperationCount,115);assert.deepEqual(manifest.extendedOperationCounts,{human:100,callback:9,internal:2,billing:4});assert.deepEqual(manifest.unsupportedHumanOperations,['createImageGeneration','uploadImage']);
 const {clients}=createClients('http://127.0.0.1:7777');
 assert.deepEqual(Object.fromEntries(['human','callback','internal','billing'].map(auth=>[auth,rows.filter(r=>extendedOperations[r.op.operationId].auth===auth).length])),{human:100,callback:9,internal:2,billing:4});
 for(const {path,method,op} of canonical){assert.equal(allOperations[op.operationId].path,path);assert.equal(allOperations[op.operationId].method,method);}
 for(const row of rows){const meta=extendedOperations[row.op.operationId];assert.equal(typeof clients[meta.auth][meta.id],'function');for(const mode of Object.keys(clients))if(mode!==meta.auth)assert.equal(clients[mode][meta.id],undefined);}
});
test('extended operation wire crosswalk with real isolated HTTP, canonical requests and successes',async t=>{
 let expected,received;
 const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);received={url:req.url,method:req.method,headers:req.headers,raw:Buffer.concat(chunks)};
  const headers={'content-type':expected.response.mime??'application/json'};
  if(req.headers['x-envai-contract-version'])headers['x-envai-contract-version']=req.headers['x-envai-contract-version'];
  if(expected.meta.id==='getAuthCsrf')headers['set-cookie']=['session=rotated; Path=/; HttpOnly'];
  res.writeHead(expected.response.status,headers);res.end(expected.response.value===undefined?(expected.response.mime?'bytes':undefined):JSON.stringify(expected.response.value));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 let receivedCookies=[];
 for(const row of rows)await t.test(row.op.operationId,async()=>{
  const {clients,state}=createClients(`http://127.0.0.1:${server.address().port}`);
  const meta=extendedOperations[row.op.operationId];const params=paramsFor(row,meta);const response=responseFor(row);expected={meta,response};received=undefined;
  if(['createImageGeneration','uploadImage'].includes(meta.id)){await assert.rejects(clients.human[meta.id](params),/require a project API key/);assert.equal(received,undefined);return;}
  const result=await clients[meta.auth][meta.id](params);
  assert.ok(received);assert.equal(received.method,meta.method);
  let path=meta.path;for(const p of meta.parameters.filter(p=>p.in==='path'))path=path.replace(`{${p.name}}`,encodeURIComponent(String(params[p.name])));
  assert.equal(new URL(received.url,'http://127.0.0.1').pathname,(meta.origin?'':'/api/v1')+path);
  assert.equal(received.headers.authorization,meta.auth==='internal'?'Bearer synthetic-internal-only':undefined);
  assert.equal(received.headers.cookie,meta.auth==='human'?'session=synthetic':undefined);
  assert.equal(received.headers['x-csrf-token'],meta.auth==='human'&&meta.method!=='GET'?'csrf-synthetic':undefined);
  if(meta.auth==='billing'){
   const h=received.headers;assert.equal(h['x-envai-billing-signature'],hmac([h['x-envai-billing-audience'],h['x-envai-billing-timestamp'],h['x-envai-billing-nonce'],meta.method,received.url,sha(received.raw)]));
  }else assert.equal(received.headers['x-envai-billing-signature'],undefined);
  if(params.body instanceof Uint8Array)assert.deepEqual(received.raw,Buffer.from(params.body));
  else if(params.body instanceof Blob)assert.deepEqual(received.raw,Buffer.from(await params.body.arrayBuffer()));
  else if(params.body!==undefined&&meta.bodyMime==='application/json')assert.deepEqual(JSON.parse(received.raw.toString()),params.body);
  if(meta.id==='getAuthCsrf')receivedCookies=state.cookies;
  if(meta.mode==='binary')assert.equal(await result.text(),'bytes');
  else assert.deepEqual(result,meta.unwrap?response.value?.data:response.value);
 });
 assert.deepEqual(receivedCookies,['session=rotated; Path=/; HttpOnly']);
});

function fixture(id){const row=rows.find(r=>r.op.operationId===id);const meta=extendedOperations[id];return {params:paramsFor(row,meta),response:responseFor(row)};}
function reply(response,headers={}){return new Response(response.value===undefined?null:JSON.stringify(response.value),{status:response.status,headers:{'content-type':response.mime??'application/json',...headers}});}

test('fresh human cookie/CSRF bootstrap, login, logout and reset rotation',async()=>{
 let cookie,csrf,calls=0,bootstrapCount=0;
 const csrfFixture=value=>({status:200,value:{data:{csrf_token:value}},mime:'application/json'});
 const contextCheck=context=>{assert.equal(context.origin,'https://synthetic.test');assert.ok(context.path.startsWith('/api/v1/'));assert.ok(Object.isFrozen(context));};
 const session={origin:'https://synthetic.test',cookie:context=>{contextCheck(context);return cookie;},csrfToken:context=>{contextCheck(context);return csrf;},acceptSetCookies:(values,context)=>{contextCheck(context);assert.equal(values.length,1);cookie=values[0].includes('Max-Age=0')?undefined:values[0].split(';')[0];if(context.path.endsWith('/login')||context.path.endsWith('/session')||context.path.endsWith('/reset'))csrf=undefined;}};
 const c=new HumanSessionClient({baseUrl:'https://synthetic.test',session,fetch:async(url,init)=>{
  calls++;const path=url.pathname;assert.equal(init.headers.has('authorization'),false);assert.equal(init.redirect,'manual');
  if(path.endsWith('/csrf')){bootstrapCount++;return reply(csrfFixture('csrf-'+bootstrapCount),{'set-cookie':'session=bootstrap-'+bootstrapCount+'; Path=/; HttpOnly'});}
  if(path.endsWith('/login')){assert.equal(init.headers.get('cookie'),'session=bootstrap-1');assert.equal(init.headers.get('X-CSRF-TOKEN'),'csrf-1');return reply(fixture('login').response,{'set-cookie':'session=rotated; Path=/; HttpOnly'});}
  if(path.endsWith('/session')){assert.equal(init.headers.get('cookie'),'session=bootstrap-2');assert.equal(init.headers.get('X-CSRF-TOKEN'),'csrf-2');return reply(fixture('logout').response,{'set-cookie':'session=; Path=/; Max-Age=0; HttpOnly'});}
  if(path.endsWith('/reset')){assert.equal(init.headers.get('cookie'),'session=bootstrap-3');assert.equal(init.headers.get('X-CSRF-TOKEN'),'csrf-3');return reply(fixture('resetPassword').response,{'set-cookie':'session=; Path=/; Max-Age=0; HttpOnly'});}
  assert.equal(init.headers.get('cookie'),'session=bootstrap-2');assert.equal(init.headers.get('X-CSRF-TOKEN'),'csrf-2');assert.equal(init.headers.get('X-Envai-Project-Id'),projectId);return reply(fixture('createApiKey').response);
 }});
 await assert.rejects(c.login(fixture('login').params),/Bootstrap/);assert.equal(calls,0);
 const bootstrap=await c.getAuthCsrf();assert.deepEqual(bootstrap,{csrf_token:'csrf-1'});csrf=bootstrap.csrf_token;assert.equal(cookie,'session=bootstrap-1');
 await c.login(fixture('login').params);assert.equal(cookie,'session=rotated');csrf='csrf-1';
 await assert.rejects(c.createApiKey(fixture('createApiKey').params),/Refresh and store/);assert.equal(calls,2);
 const fresh=await c.getAuthCsrf();await assert.rejects(c.createApiKey(fixture('createApiKey').params),/Refresh and store/);csrf=fresh.csrf_token;
 await assert.rejects(c.createApiKey({body:fixture('createApiKey').params.body}),/project scope/);await c.createApiKey(fixture('createApiKey').params);assert.equal(calls,4);
 await c.logout();assert.equal(cookie,undefined);assert.equal(csrf,undefined);await assert.rejects(c.resetPassword(fixture('resetPassword').params),/Bootstrap/);assert.equal(calls,5);
 csrf=(await c.getAuthCsrf()).csrf_token;await c.resetPassword(fixture('resetPassword').params);assert.equal(cookie,undefined);assert.equal(csrf,undefined);await assert.rejects(c.login(fixture('login').params),/Bootstrap/);assert.equal(calls,7);
});
test('wrong credential/configuration/parameter modes fail before any request',async()=>{
 let calls=0;const fetch=async()=>{calls++;throw Error('must not fetch');};
 for(const baseUrl of ['invalid','http://external.test','https://user:pass@example.test','https://example.test/a','https://example.test?x=1','https://example.test#x'])assert.throws(()=>new PublicCallbackClient({baseUrl,fetch}),TypeError);
 assert.throws(()=>new HumanSessionClient({baseUrl:'http://control-plane',session:{},fetch}),TypeError);
 assert.throws(()=>new HumanSessionClient({baseUrl:'https://other.invalid',session:{origin:'https://synthetic.test',cookie:()=>{throw Error('must not inspect');},csrfToken:()=>undefined,acceptSetCookies:()=>{}},fetch}),/exact configured origin/);
 assert.throws(()=>new InternalServiceClient({baseUrl:'http://control-plane',serviceBearer:'internal-only',fetch}),TypeError);
 assert.throws(()=>new InternalServiceClient({baseUrl:'https://example.test',serviceBearer:'envai_sk_synthetic',fetch}),TypeError);
 assert.throws(()=>new InternalServiceClient({baseUrl:'https://example.test',serviceBearer:' ',fetch}),TypeError);
 assert.throws(()=>new PublicCallbackClient({baseUrl:'https://example.test',requestTimeoutMs:0,fetch}),RangeError);
 const {clients}=createClients('https://synthetic.test',fetch);
 await assert.rejects(clients.human.extendedTransport.request(extendedOperations.reserveBilling,{},{}),/credential mode/);
 await assert.rejects(clients.callback.healthCheck({}, {headers:{Cookie:'secret'}}),/arbitrary headers/);
 await assert.rejects(clients.callback.healthCheck({authorization:'secret'}),/Unknown request parameter/);
 await assert.rejects(clients.human.getCompany({company_id:'..'}),/path parameter/);
 await assert.rejects(clients.human.getCompany({company_id:'invalid'}),ProtocolError);
 await assert.rejects(clients.human.listCompletions({...fixture('listCompletions').params,'X-Envai-Contract-Version':'2'}),/selected by/);
 await assert.rejects(clients.human.listApiKeys({'X-Envai-Project-Id':'a\r\nb'}),TypeError);
 await assert.rejects(clients.human.listApiKeys({'X-Envai-Project-Id':'wrong'}),ProtocolError);
 await assert.rejects(clients.callback.receiveStripeBillingWebhook({body:new Uint8Array([0x7b,0x7d])}),/Missing HTTP Stripe-Signature/);
 await assert.rejects(clients.callback.receiveStripeBillingWebhook({'Stripe-Signature':'fixture',body:{}}),/exact raw/);
 await assert.rejects(clients.callback.receiveStripeBillingWebhook({'Stripe-Signature':'fixture',body:new Uint8Array([255])}),/Invalid raw JSON/);
 await assert.rejects(clients.callback.receiveElevenLabsCallback({'ElevenLabs-Signature':'fixture',body:'not raw bytes'}),/exact raw Blob/);
 await assert.rejects(clients.internal.internalWikiDispatch({body:undefined}),ProtocolError);
 await assert.rejects(clients.internal.internalWikiDispatch({body:{value:NaN}}),/serializable JSON/);
 await assert.rejects(clients.human.createImageGeneration(fixture('createImageGeneration').params),/require a project API key/);
 await assert.rejects(clients.human.uploadImage(fixture('uploadImage').params),/require a project API key/);
 const c=new EnvaiClient({baseUrl:'https://synthetic.test',apiKey:'project-key',fetch});await assert.rejects(c.createApiKey({body:{}}),/human console session/);assert.equal(calls,0);
});
test('exact callback bytes and no retry, fallback, credential forwarding or private error content',async()=>{
 const raw=new TextEncoder().encode('{ "fixture":  true, "value": "è" }\n');let calls=0;
 const c=new PublicCallbackClient({baseUrl:'https://synthetic.test',fetch:async(url,init)=>{
  calls++;assert.equal(url.origin,'https://synthetic.test');assert.equal(init.headers.get('Stripe-Signature'),'synthetic-signature');assert.equal(init.headers.has('authorization'),false);assert.equal(init.headers.has('cookie'),false);assert.deepEqual(new Uint8Array(await init.body.arrayBuffer()),raw);
  return new Response('private-synthetic-value',{status:302,headers:{location:'https://other.invalid/private'}});
 }});
 await assert.rejects(c.receiveStripeBillingWebhook({'Stripe-Signature':'synthetic-signature',body:raw}),/Redirect refused/);assert.equal(calls,1);
 for(const response of [()=>new Response('private-synthetic-value',{status:503}),()=>new Response('private-synthetic-value',{status:200}),()=>new Response('{}',{status:200}),()=>new Response('{}',{status:201})]){
  let count=0;const c=new PublicCallbackClient({baseUrl:'https://synthetic.test',fetch:async()=>{count++;return response();}});await assert.rejects(c.receiveStripeBillingWebhook({'Stripe-Signature':'synthetic-signature',body:raw}),e=>!String(e).includes('private-synthetic-value'));assert.equal(count,1);
 }
 const transportFailure=new PublicCallbackClient({baseUrl:'https://synthetic.test',fetch:async()=>{throw Error('private-synthetic-value');}});await assert.rejects(transportFailure.healthCheck(),e=>!String(e).includes('private-synthetic-value'));
 const abort=new AbortController();abort.abort();await assert.rejects(c.healthCheck({}, {signal:abort.signal}),{name:'AbortError'});assert.equal(calls,1);
});
test('billing signing snapshot and private mode constraints are enforced without sending invalid proof',async()=>{
 const params=fixture('checkAdmissionBilling').params;let calls=0;
 for(const sign of [()=>{throw Error(secret);},()=>undefined,input=>({...signer(input),timestamp:'1'}),input=>({...signer(input),nonce:'bad'}),input=>({...signer(input),signature:'bad'}),input=>({...signer(input),audience:'other'})]){
  const c=new BillingServiceClient({baseUrl:'https://synthetic.test',sign,fetch:async()=>{calls++;throw Error('must not fetch');}});
  await assert.rejects(c.checkAdmissionBilling(params),e=>e instanceof ProtocolError&&!String(e).includes(secret));
 }
 const c=new BillingServiceClient({baseUrl:'https://synthetic.test',sign:signer,fetch:async()=>{calls++;throw Error('must not fetch');}});
 await assert.rejects(c.checkAdmissionBilling({...params,'X-Envai-Billing-Signature':'caller'}),/configured signer/);assert.equal(calls,0);
 const original=structuredClone(params.body);const target=new BillingServiceClient({baseUrl:'http://control-plane',allowPrivateHttp:true,sign:async input=>{assert.equal(input.path,'/internal/v1/billing/admissions/check');assert.equal(input.bodySha256,sha(JSON.stringify(original)));params.body.project_id='changed-during-sign';return signer(input);},fetch:async(url,init)=>{calls++;assert.equal(url.origin,'http://control-plane');assert.equal(init.body,JSON.stringify(original));assert.equal(init.headers.has('authorization'),false);assert.equal(init.headers.has('cookie'),false);return reply(fixture('checkAdmissionBilling').response);}});
 await target.checkAdmissionBilling(params);assert.equal(calls,1);
});

test('uncertain identity transition requires fresh CSRF and rejects overlapping operations and adapter origin drift',async()=>{
 let cookie='session=original',csrf='original-token',calls=0,releaseLogin;
 const gate=new Promise((_,reject)=>{releaseLogin=reject;});
 const session={origin:'https://synthetic.test',cookie:()=>cookie,csrfToken:()=>csrf,acceptSetCookies:values=>{cookie=values[0].split(';')[0];}};
 const c=new HumanSessionClient({baseUrl:'https://synthetic.test',session,fetch:async(url)=>{
  calls++;
  if(url.pathname.endsWith('/login'))return gate;
  if(url.pathname.endsWith('/csrf'))return reply({status:200,value:{data:{csrf_token:'fresh-token'}},mime:'application/json'},{'set-cookie':'session=fresh; Path=/; HttpOnly'});
  return reply(fixture('createApiKey').response);
 }});
 const login=c.login(fixture('login').params);
 await assert.rejects(c.getAuthCsrf(),/in progress/);
 await assert.rejects(c.listCompanies(),/in progress/);
 assert.equal(calls,1);
 releaseLogin(Error('transport disconnected'));
 await assert.rejects(login,/HTTP transport failed/);
 await assert.rejects(c.createApiKey(fixture('createApiKey').params),/Refresh and store/);
 const fresh=await c.getAuthCsrf();assert.equal(cookie,'session=fresh');assert.equal(calls,2);
 await assert.rejects(c.createApiKey(fixture('createApiKey').params),/Refresh and store/);csrf=fresh.csrf_token;
 await c.createApiKey(fixture('createApiKey').params);assert.equal(calls,3);
 session.origin='https://other.invalid';await assert.rejects(c.getAuthCsrf(),/origin changed/);assert.equal(calls,3);
});

test('registration and human HTTP 401/419 require fresh CSRF even with a retained cookie',async()=>{
 let csrf='old-token',calls=0,refresh=0,status=200;
 const session={origin:'https://synthetic.test',cookie:()=> 'session=synthetic',csrfToken:()=>csrf,acceptSetCookies:()=>{}};
 const client=new HumanSessionClient({baseUrl:'https://synthetic.test',session,fetch:async(url,init)=>{
  calls++;const path=url.pathname;
  if(path.endsWith('/csrf'))return reply({status:200,value:{data:{csrf_token:'refreshed-'+(++refresh)}},mime:'application/json'});
  if(path.endsWith('/register-from-invitation'))return reply(fixture('registerFromInvitation').response);
  if(path.endsWith('/register'))return reply(fixture('registerUser').response);
  if(path.endsWith('/companies')&&init.method==='GET')return status===200?reply(fixture('listCompanies').response):new Response('private-synthetic-value',{status});
  return reply(fixture('createApiKey').response);
 }});
 for(const id of ['registerUser','registerFromInvitation']){
  await client[id](fixture(id).params);const before=calls;
  await assert.rejects(client.createApiKey(fixture('createApiKey').params),/Refresh and store/);assert.equal(calls,before);
  const fresh=await client.getAuthCsrf();await assert.rejects(client.createApiKey(fixture('createApiKey').params),/Refresh and store/);csrf=fresh.csrf_token;
  await client.createApiKey(fixture('createApiKey').params);
 }
 for(const code of [401,419]){
  status=code;await assert.rejects(client.listCompanies(),e=>e.httpStatus===code&&!String(e).includes('private-synthetic-value'));const before=calls;
  await assert.rejects(client.createApiKey(fixture('createApiKey').params),/Refresh and store/);assert.equal(calls,before);
  csrf=(await client.getAuthCsrf()).csrf_token;await client.createApiKey(fixture('createApiKey').params);
 }
 assert.equal(refresh,4);
});
