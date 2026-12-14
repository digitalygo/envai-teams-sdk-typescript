import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { EnvaiClient, ProtocolError, CompatibilityError, LocalUnsupportedError, NotFoundError, SignatureError, ToolRequestVerifier, ClientToolRegistry, ClientToolRunner, MemoryToolStateStore, canonicalize, parseEvent } from '../dist/index.js';
import { capabilities, chatId, turnId, event, json, requestEvent } from './helpers.mjs';

const approved = { ...capabilities, features: ['pii_anonymization'] };
const attachmentId = 'catt_01j5abcdefghjkmnpqrstvwxyz';
const withResolver = feature => ({ ...capabilities, features: ['chat_attachments', 'pii_anonymization', feature] });
const accepted = { status: 'accepted', turn_id: turnId, anonymize: true };
const dictionary = { '[CITY_1]': 'Synthetic City' };
const protectedBody = { message: 'Example [CITY_1]', anonymize: true, dictionary };
const recover = (data, status = 200) => json(data, status, { 'cache-control': 'no-store' });
const makeClient = (fetch, options = {}) => new EnvaiClient({
  baseUrl: 'https://offline.test', apiKey: 'fixture-key', fetch, retry: { maxRetries: 0 }, ...options,
});
const send = (client, body = protectedBody) => client.chats.sendMessage({ chat_id: chatId, body });

for (const features of [[], { pii_anonymization: false }]) {
  test('unadvertised PII sends no private message and performs no recovery', async () => {
    const calls = [];
    const c = makeClient(async (url, init) => { calls.push([init.method, new URL(url).pathname]); return json({ ...approved, features }); });
    await assert.rejects(send(c), CompatibilityError);
    await assert.rejects(c.chats.recoverDictionary({ chat_id: chatId }), CompatibilityError);
    assert.deepEqual(calls, Array.from({ length: 2 }, () => ['GET', '/api/v1/atp/v3/capabilities']));
  });
}

test('standard and protected messages are isolated and only the opt-in needs a positive acknowledgment', async () => {
  const calls = [];
  const c = makeClient(async (url, init) => {
    if (url.endsWith('/capabilities')) { assert.equal(init.cache, 'no-store'); return json(approved); }
    const body = JSON.parse(init.body);
    calls.push({ body, cache: init.cache });
    return body.anonymize === true ? json(accepted, 202) : json({ status: 'accepted', turn_id: turnId }, 202);
  });
  assert.equal((await send(c)).anonymize, true);
  await send(c, { message: 'ordinary' });
  assert.deepEqual(calls, [{ body: protectedBody, cache: 'no-store' }, { body: { message: 'ordinary' }, cache: undefined }]);
});

test('privacy options are validated before HTTP even when ordinary strict validation is off', async () => {
  let calls = 0;
  const c = makeClient(async () => { calls++; throw Error('unexpected'); });
  const oversizedDictionary = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`[CITY_${index + 1}]`, 'a'.repeat(4096)]));
  for (const body of [
    { ...protectedBody, anonymize: 'true' },
    { ...protectedBody, anonymize: false },
    { ...protectedBody, dictionary: { not_a_placeholder: 'Synthetic City' } },
    { ...protectedBody, dictionary: [] },
    { ...protectedBody, dictionary: oversizedDictionary },
    { ...protectedBody, toJSON: () => ({ message: 'ordinary' }) },
  ]) await assert.rejects(send(c, body), error => error instanceof ProtocolError && error.raw === undefined);
  assert.equal(calls, 0);
});

test('a dictionary without anonymize is refused locally with zero wire, not even a capability preflight', async () => {
  const calls = [];
  const c = makeClient(async (url, init) => { calls.push([init.method, new URL(url).pathname]); return json(approved); });
  for (const body of [{ message: 'hello', dictionary }, { ...protectedBody, anonymize: false }]) {
    await assert.rejects(send(c, body), error => error instanceof LocalUnsupportedError
      && error.message === 'A dictionary requires anonymize=true' && error.raw === undefined);
  }
  assert.deepEqual(calls, []);
});

test('a protected turn with attachments needs an advertised protected resolver and is never sent unprotected', async () => {
  const posted = [];
  const client = (features, answer) => makeClient(async (url, init) => {
    if (url.endsWith('/capabilities')) return json({ ...capabilities, features });
    posted.push(JSON.parse(init.body));
    return answer();
  });
  const body = { message: 'read this', anonymize: true, attachment_ids: [attachmentId] };
  const params = { chat_id: chatId, body, idempotencyKey: 'idem-protected-attachment' };
  // No resolver advertised: the turn is refused after negotiation and no message reaches the wire.
  for (const features of [['chat_attachments', 'pii_anonymization'], ['pii_anonymization', 'chat_attachment_ocr_pii'], ['chat_attachments']]) {
    await assert.rejects(client(features, () => json(accepted, 202)).sendChatMessage(params), CompatibilityError);
  }
  assert.deepEqual(posted, []);
  // Each advertised turn resolver admits the turn; the acceptance must confirm protection and the attachments.
  for (const feature of ['chat_attachment_protected_text', 'chat_attachment_ocr_pii', 'chat_attachment_direct_text_pii']) {
    const accepted202 = () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: [attachmentId] }, 202);
    const result = await client(['chat_attachments', 'pii_anonymization', feature], accepted202).sendChatMessage(params);
    assert.equal(result.anonymize, true);
  }
  assert.deepEqual(posted, [body, body, body]);
  // An acceptance that drops protection or the attachment ids is an uncertain mutation and is never retried.
  for (const answer of [
    () => json({ status: 'accepted', turn_id: turnId, attachment_ids: [attachmentId] }, 202),
    () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: ['catt_other'] }, 202),
    () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: [attachmentId] }, 200),
  ]) {
    const before = posted.length;
    await assert.rejects(client(['chat_attachments', 'pii_anonymization', 'chat_attachment_ocr_pii'], answer).sendChatMessage(params),
      error => error instanceof ProtocolError && error.raw === undefined);
    assert.equal(posted.length, before + 1);
  }
});

test('no ACK, wrong success status, and malformed protected receipt are never accepted or resent', async () => {
  let posts = 0;
  for (const response of [
    () => json({ status: 'accepted', turn_id: turnId }, 202),
    () => json(accepted, 200),
    () => json({ ...accepted, turn_id: 'wrong-scope' }, 202),
    () => json(accepted, 202, { 'X-Envai-Contract-Version': '2' }),
  ]) {
    const c = makeClient(async url => { if (url.endsWith('/capabilities')) return json(approved); posts++; return response(); });
    await assert.rejects(send(c), error => error instanceof ProtocolError && error.raw === undefined);
  }
  assert.equal(posts, 4);
});

test('recover chat or turn dictionary by scope with no-store semantics and no private response observations', async () => {
  const observed = [];
  const c = makeClient(async (url, init) => {
    if (url.endsWith('/capabilities')) return json(approved);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers.get('authorization'), 'Bearer fixture-key');
    const turn = new URL(url).searchParams.get('turn_id');
    return recover(turn === null ? { chat_id: chatId, dictionary, dictionary_revision: 2 }
      : { chat_id: chatId, turn_id: turn, dictionary_delta: dictionary, dictionary_revision: 3 });
  }, { strictValidation: true, onObservation: value => observed.push(value) });
  assert.deepEqual((await c.chats.recoverDictionary({ chat_id: chatId })).dictionary, dictionary);
  assert.deepEqual((await c.recoverChatDictionary({ chat_id: chatId, turn_id: turnId })).dictionary_delta, dictionary);
  assert.doesNotMatch(JSON.stringify(observed), /Synthetic City/);
});

test('reject mismatched/malformed recovery, invalid request IDs and unverified legacy requests', async () => {
  let calls = 0;
  for (const response of [
    () => recover({ chat_id: chatId, turn_id: turnId, dictionary_delta: dictionary, dictionary_revision: 1 }),
    () => recover({ chat_id: 'cht_01ARZ3NDEKTSV4RRFFQ69G5FAW', dictionary, dictionary_revision: 1 }),
    () => recover({ chat_id: chatId, dictionary: { '[CITY_1]': 4 }, dictionary_revision: 1 }),
    () => json({ chat_id: chatId, dictionary, dictionary_revision: 1 }),
  ]) {
    const c = makeClient(async url => { calls++; return url.endsWith('/capabilities') ? json(approved) : response(); });
    await assert.rejects(c.recoverChatDictionary({ chat_id: chatId }), error => error instanceof ProtocolError && error.raw === undefined);
  }
  const c = makeClient(async () => { calls++; throw Error('unexpected'); }, { contractVersion: 2 });
  await assert.rejects(c.recoverChatDictionary({ chat_id: chatId }), CompatibilityError);
  const v3 = makeClient(async () => { calls++; throw Error('unexpected'); });
  await assert.rejects(v3.recoverChatDictionary({ chat_id: chatId, turn_id: 'invalid' }), ProtocolError);
  assert.equal(calls, 8);
});

test('a private 404 is classified from the HTTP status alone and never surfaces untrusted fields', async () => {
  const hostile = { type: 'leaked_type', code: 'Synthetic City', message: 'Synthetic City', details: dictionary };
  for (const body of [{ error: hostile }, { error: { message: 'Synthetic City' } }, {}]) {
    const c = makeClient(async url => url.endsWith('/capabilities') ? json(approved) : recover(body, 404));
    await assert.rejects(c.recoverChatDictionary({ chat_id: chatId }), error =>
      error instanceof NotFoundError && error.httpStatus === 404 && error.type === 'not_found' && error.code === null
      && error.details === null && error.message === 'HTTP 404' && !JSON.stringify(error).includes('Synthetic City')
      && !JSON.stringify(error).includes('leaked_type'));
  }
});

function turnEvent(type, seq, data) {
  return { ...event('turn.started', seq), v: 3, type, agent: null, data: { turn_id: turnId, ...data } };
}
const delta = turnEvent('turn.dictionary.delta', 2, { dictionary_delta: dictionary, dictionary_revision: 1 });
function terminal(type, seq) {
  const sample = event(type, seq);
  return turnEvent(type, seq, { ...sample.data, anonymize: true, dictionary_delta: dictionary, dictionary_revision: 1 });
}

test('typed PII events and protected terminals round-trip and malformed private diagnostics are redacted', () => {
  const start = turnEvent('turn.anonymization.started', 1, {});
  const finish = turnEvent('turn.anonymization.finished', 3, { status: 'succeeded' });
  for (const sample of [start, delta, finish, ...['turn.completed', 'turn.cancelled', 'turn.failed'].map(type => terminal(type, 4))]) {
    const parsed = parseEvent(sample);
    assert.equal(parsed.known, true);
    assert.deepEqual(parsed.data, sample.data);
  }
  for (const sample of [
    { ...delta, data: { ...delta.data, dictionary_revision: Number.MAX_SAFE_INTEGER + 2 } },
    { ...delta, data: { ...delta.data, dictionary_revision: 'invalid' } },
    { ...delta, data: { ...delta.data, turn_id: 'cmpl_01ARZ3NDEKTSV4RRFFQ69G5FAW' } },
    { ...delta, v: 2 },
  ]) assert.throws(() => parseEvent(sample), error => error instanceof ProtocolError && error.raw === undefined);
});

test('tracked send sees protected SSE dictionary and terminal, and does not post again', async () => {
  let controller, posts = 0;
  const frame = value => new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
  const c = makeClient(async (url, init) => {
    if (url.endsWith('/capabilities')) return json(approved);
    if (init.method === 'GET') return new Response(new ReadableStream({ start(stream) {
      controller = stream; stream.enqueue(frame(event('ping', 0)));
    } }), { headers: { 'content-type': 'text/event-stream', 'X-Envai-Contract-Version': '3' } });
    posts++;
    for (const item of [turnEvent('turn.anonymization.started', 1, {}), delta, terminal('turn.completed', 3)]) {
      controller.enqueue(frame(item));
    }
    return json(accepted, 202);
  });
  const result = await c.sendAndWait(chatId, protectedBody, { maxReconnects: 0 });
  assert.deepEqual(result.terminal.data.dictionary_delta, dictionary);
  assert.equal(posts, 1);
});

test('scoped foreground signing verifies a benign synthetic request and skips legacy fallback', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'candidate-fixture', alg: 'EdDSA', use: 'sig' };
  const request = requestEvent();
  request.v = 3;
  request.data.call_id = 'tc_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  request.data.tool_name = 'synthetic_tool';
  request.data.args = { input: 'example' };
  const preimage = ['envai-teams:client-tool:scope:v1', request.chat_id, request.turn_id,
    request.data.call_id, request.data.tool_name, canonicalize(request.data.args)].join('\n');
  request.data.signature.scoped = { version: 1, kid: jwk.kid, sig: sign(null, Buffer.from(preimage), privateKey).toString('base64url') };
  const verifier = new ToolRequestVerifier({ get: async () => ({ keys: [jwk] }) });
  await verifier.verifyScoped(parseEvent(request), request.chat_id, request.turn_id);
  const effects = [];
  const runner = new ClientToolRunner({
    verifier, scope: 'candidate-fixture', store: new MemoryToolStateStore(),
    registry: new ClientToolRegistry().register({ name: 'synthetic_tool', parameters: { type: 'object' },
      handler: args => { effects.push(args); return 'done'; } }),
    submit: async () => {},
  });
  await runner.acceptScoped(parseEvent(request), request.chat_id, request.turn_id);
  await runner.drain();
  assert.deepEqual(effects, [{ input: 'example' }]);
  const withoutProof = structuredClone(request);
  delete withoutProof.data.signature.scoped;
  await assert.rejects(verifier.verifyScoped(parseEvent(withoutProof), request.chat_id, request.turn_id), SignatureError);
  await assert.rejects(runner.acceptScoped(parseEvent(withoutProof), request.chat_id, request.turn_id), SignatureError);
  assert.equal(effects.length, 1);
});
