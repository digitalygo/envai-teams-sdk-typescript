import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EnvaiClient,compileDefinitions,validatePIIPolicy} from '../dist/index.js';
import {capabilities,chatId,turnId,json} from './helpers.mjs';
const snapshot={turn_id:turnId,messages:[{role:'user',content:'[EMAIL_1]'}],dictionary_revision:1,source_seq:42,receipt:'opaque-synthetic-receipt',dictionary:{'[EMAIL_1]':'synthetic@example.test'}};
const features=['pii_anonymization','protected_client_context_v1','tool_pii_policy_v1'];
test('private protected context roundtrip keeps exact dictionary and receipt',async()=>{
 const seen=[];const c=new EnvaiClient({baseUrl:'https://offline.test',apiKey:'synthetic-key',fetch:async(url,init)=>{
  if(new URL(url).pathname.endsWith('/capabilities')) return json({...capabilities,features});
  seen.push({url,init});
  if(init.method==='GET'){assert.equal(new URL(url).searchParams.get('turn_id'),turnId);assert.equal(init.cache,'no-store');return json(snapshot,200,{'Cache-Control':'no-store'});}
  return json({status:'accepted',turn_id:turnId,anonymize:true},202);
 }});
 const recovered=await c.chats.recoverProtectedContext({chat_id:chatId,turn_id:turnId});
 assert.deepEqual(recovered,snapshot);
 await c.chats.sendMessage({chat_id:chatId,idempotencyKey:'test-key',body:{message:'new',anonymize:true,protected_context:recovered}});
 assert.deepEqual(JSON.parse(seen[1].init.body).protected_context,snapshot);
 assert.equal(seen[1].init.headers.get('Idempotency-Key'),'test-key');
});
test('protected snapshot rejects missing capability, missing idempotency and scope mismatch',async()=>{
 for(const mode of ['capability','cache','scope']){
  let sent=0;const c=new EnvaiClient({baseUrl:'https://offline.test',fetch:async(url)=>{
   if(new URL(url).pathname.endsWith('/capabilities'))return json({...capabilities,features:mode==='capability'?['pii_anonymization']:features});
   sent++;return json({...snapshot,...(mode==='scope'?{turn_id:turnId.slice(0,-1)+(turnId.endsWith('0')?'1':'0')}:{})},200,mode==='cache'?{}:{'Cache-Control':'no-store'});
  }});
  await assert.rejects(c.sendChatMessage({chat_id:chatId,body:{message:'x',anonymize:true,protected_context:snapshot}}),/Idempotency-Key/);
  assert.equal(sent,0);
  await assert.rejects(c.sendChatMessage({chat_id:chatId,idempotencyKey:'test',body:{message:'x',anonymize:true,protected_context:snapshot,resume_after_seq:41}}),/cursor precedes/);
  assert.equal(sent,0);
  await assert.rejects(c.recoverProtectedContext({chat_id:chatId,turn_id:turnId}));
  assert.equal(sent,mode==='capability'?0:1);
 }
});
test('manifest PII validates and copies field-level policy',()=>{
 const pii={output:{'/response':'optional','/id':'none'}};
 const input={format_version:'1',tools:{echo:{name:'echo',kind:'client',parameters:{type:'object'},pii}},agents:{},teams:{}};
 assert.deepEqual(compileDefinitions(input).tools.echo.pii,pii);
 for(const bad of [null,[],{unknown:{}},{output:[]},{output:{bad:'none'}},{output:{'/~9':'required'}},{output:{'/id':'always'}}])assert.throws(()=>validatePIIPolicy(bad));
});

test('direct PII tool declaration requires advertised capability and policy echo',async()=>{
 const {responses}=JSON.parse(readFileSync(new URL('../testdata/tenancy-responses.json',import.meta.url),'utf8'));
 const pii={output:{'/response':'required'}};
 for(const mode of ['missing','mismatch','match']){
  let sent=0;const c=new EnvaiClient({baseUrl:'https://offline.test',apiKey:'synthetic-key',fetch:async(url,init)=>{
   if(new URL(url).pathname.endsWith('/capabilities'))return json({...capabilities,features:mode==='missing'?[]:['tool_pii_policy_v1']});
   sent++;assert.deepEqual(JSON.parse(init.body).pii,pii);
   return json({data:{...responses.ProjectTool,pii:mode==='match'?pii:{}}},201);
  }});
  const result=c.createProjectTool({body:{name:'echo',parameters:{type:'object'},pii}});
  if(mode==='match')assert.deepEqual((await result).pii,pii);else await assert.rejects(result);
  assert.equal(sent,mode==='missing'?0:1);
 }
});

test('private recovery error codes are static endpoint/status allowlisted, not arbitrary fields',async()=>{
 for(const [operation,status,code,expected,mode] of [
  ['get',409,'protected_context_unavailable','protected_context_unavailable'],
  ['get',503,'protected_context_unavailable','protected_context_unavailable'],
  ['post',422,'invalid_protected_context','invalid_protected_context'],
  ['post',409,'protected_context_conflict','protected_context_conflict'],
  ['get',422,'invalid_protected_context',null],
  ['post',409,'protected_context_unavailable',null],
  ['ordinary',409,'protected_context_conflict',null],
  ['dictionary',409,'protected_context_unavailable',null],
  ['get',409,'raw_secret_like_data',null],
  ['post',422,'invalid_protected_context_raw_secret_like_data',null],
  ['get',409,['protected_context_unavailable'],null],
  ['get',409,'protected_context_unavailable',null,'oversize'],
 ]){
  const observations=[];
  const c=new EnvaiClient({onObservation:event=>observations.push(event),baseUrl:'https://offline.test',apiKey:'synthetic-key',fetch:async(url)=>{
   if(new URL(url).pathname.endsWith('/capabilities'))return json({...capabilities,features});
   const data={error:{code,type:'raw_secret_like_data',message:'raw_secret_like_data',details:mode==='oversize'?'x'.repeat(9000):'raw_secret_like_data'}};
   return json(data,status,{'x-request-id':'raw_secret_like_data'});
  }});
  let call;
  if(operation==='get')call=c.chats.recoverProtectedContext({chat_id:chatId,turn_id:turnId});
  else if(operation==='dictionary')call=c.recoverChatDictionary({chat_id:chatId,turn_id:turnId});
  else call=c.chats.sendMessage({chat_id:chatId,idempotencyKey:'test-key',body:{message:'new',anonymize:true,...(operation==='post'?{protected_context:snapshot}:{})}});
  await assert.rejects(call,error=>{
   assert.equal(error.httpStatus,status);
   assert.equal(error.code,expected);
   assert.equal(error.details,null);
   assert.equal(error.requestId,null);
   assert.ok(!JSON.stringify(error).includes('raw_secret_like_data'));
   assert.ok(!String(error).includes('raw_secret_like_data'));
   return true;
  });
  assert.ok(!JSON.stringify(observations).includes('raw_secret_like_data'));
 }
});
