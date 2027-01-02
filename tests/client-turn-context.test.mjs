import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvaiClient, ProtocolError } from '../dist/index.js';
import { capabilities, json } from './helpers.mjs';

const body={message:'test',model:'vendor/model',client_turn_context:{system_prompt:'prompt',tools:[{name:'read',description:'fixture',parameters:{type:'object',properties:{}},timeout_seconds:600}]}};
const digest='860ce5a12365060413bc345b6287a08a831f8437707f917a9abdfc068eb2c2e2';
for(const mode of ['accepted','missing capability','missing key','missing digest','mismatch']) test(`client-owned exact turn ${mode}`,async()=>{
 let posts=0;
 const c=new EnvaiClient({baseUrl:'https://example.test/api/v1',apiKey:'synthetic',fetch:async(url,init)=>{
  if(String(url).endsWith('/capabilities')) return json({...capabilities,features:mode==='missing capability'?[]:['client_turn_context_v1']});
  posts++;
  assert.match(String(url),/\/chats\/cht_01ARZ3NDEKTSV4RRFFQ69G5FAV\/messages-with-model$/);
  assert.equal(init.method,'POST');assert.equal(init.headers.get('authorization'),'Bearer synthetic');assert.equal(init.headers.get('idempotency-key'),'qa-key');assert.equal(init.headers.get('x-envai-contract-version'),'3');
  assert.deepEqual(JSON.parse(init.body),body);
  return json({status:'accepted',turn_id:'cmpl_01ARZ3NDEKTSV4RRFFQ69G5FAV',...(mode==='missing digest'?{}:{client_turn_context_digest:mode==='mismatch'?'a'.repeat(64):digest})},202);
 }});
 const request=c.chats.sendMessageWithModel({chat_id:'cht_01ARZ3NDEKTSV4RRFFQ69G5FAV',body,idempotencyKey:mode==='missing key'?undefined:'qa-key'});
 if(mode==='accepted') assert.equal((await request).client_turn_context_digest,digest);
 else await assert.rejects(request,mode==='missing capability'?/client_turn_context_v1/:ProtocolError);
 assert.equal(posts,['accepted','missing digest','mismatch'].includes(mode)?1:0);
});
