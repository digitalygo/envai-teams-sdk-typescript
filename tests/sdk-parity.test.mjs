import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { event } from './helpers.mjs';
import { EnvaiClient, CompatibilityError, ProtocolError, EnvaiError, LocalUnsupportedError, taskEventEnvelope, taskEventInner } from '../dist/index.js';

// The accepted, language-neutral parity corpus (evidence/sdk-parity-accepted.json, revision 3,
// 53 cases) is consumed here through the real public transport: a Node HTTP loopback server, the
// public client constructor and the public operation, stream and waiter entry points only. No
// fetch is injected, no private transport is reached and no hand-built request is sent.
//
// The corpus is served verbatim: every scripted response header, status and body is written
// exactly as recorded, no acknowledgment is mirrored and no scripted query is rewritten. Three
// harness rules are recording details rather than deviations from the fixture:
//
//  1. Operation identity. The capability preflight travels as the internal negotiation
//     operation; it resolves to the same wire route as the public getCapabilities operation and
//     is recorded under that public id.
//  2. Deterministic deadline gating. A response scripted with after_deadline is held until
//     after the public waiter's original deadline, even if fetch has already closed the socket.
//  3. Native-task opt-in. The client opts into native-tasks-v1 exactly for the cases whose
//     scripted answers acknowledge the extension; the remaining cases run without the opt-in and
//     the SDK must not send the extension header for them.
const corpusPath = new URL('../testdata/parity/sdk-parity-accepted.json', import.meta.url);
const corpusBytes = readFileSync(corpusPath);
const CORPUS_SHA256 = 'fd3f1f8f276dea9e20c39db7bac8ddc645df4af627196083d9724f7b89043e02';
const SERVER_PIN = '942e61b745914617d2c146ace2a4b311850729f7';
const CASE_COUNT = 53;
const SYNTHETIC_KEY = 'parity-synthetic-project-key';
const OPERATION_ALIASES = { negotiateContract: 'getCapabilities' };
const corpus = JSON.parse(corpusBytes.toString('utf8'));

const constants = corpus.constants;
const resolveConstants = value => {
  if (typeof value === 'string') return value.startsWith('$constants.') ? constants[value.slice('$constants.'.length)] : value;
  if (Array.isArray(value)) return value.map(resolveConstants);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveConstants(item)]));
  return value;
};
const argumentsFor = tc => {
  const omitted = new Set(tc.client.omit ?? []);
  return Object.fromEntries(Object.entries(tc.client.arguments).filter(([name]) => !omitted.has(name)).map(([name, value]) => [name, resolveConstants(value)]));
};
const resolveBody = response => {
  if (!response.body_ref) return response.body;
  let current = corpus;
  for (const segment of response.body_ref.split('/')) current = current[segment];
  return current;
};
const normalizeReason = value => String(value).trim().replace(/\.+$/, '').toLowerCase();
const pointer = (document, path) => {
  let current = document;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object' || !(segment in current)) return { present: false, value: undefined };
    current = current[segment];
  }
  return { present: true, value: current };
};
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const classify = error => {
  if (error instanceof LocalUnsupportedError) return { category: 'local_unsupported', detail: { reason: error.message } };
  if (error instanceof CompatibilityError && /API key management/.test(error.message)) return { category: 'local_unsupported', detail: {} };
  if (error instanceof CompatibilityError) return { category: 'compatibility', detail: { reason: error.message } };
  if (error instanceof ProtocolError) return { category: 'protocol', detail: { reason: error.message } };
  if (error instanceof EnvaiError) return { category: 'api', detail: { status: error.httpStatus, type: error.type, code: error.code } };
  if (error?.name === 'TimeoutError') return { category: 'timeout', detail: {} };
  if (error?.name === 'AbortError') return { category: 'cancelled', detail: {} };
  return { category: 'unknown', detail: { reason: error?.message } };
};

const writable = res => !res.writableEnded && !res.destroyed;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function handleRequest(req, res, tc, state) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const record = { method: req.method, target: req.url, path, query: url.searchParams, headers: req.headers, body, parts: {}, files: {}, responseStatus: 0, responseHeaders: {}, scriptedBody: undefined };
  const contentType = req.headers['content-type'] ?? '';
  if (contentType.startsWith('multipart/form-data')) {
    const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
    for (const [name, value] of form) {
      if (typeof value === 'string') (record.parts[name] ??= []).push(value);
      else (record.files[name] ??= []).push(value.name);
    }
  }
  const routeIndex = (tc.routes ?? []).findIndex(route => route.method === req.method && route.path === path);
  if (routeIndex < 0) {
    state.failures.push(`unscripted request ${req.method} ${path}`);
    record.responseStatus = 501;
    state.requests.push(record);
    res.writeHead(501, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'unscripted', message: 'no route' } }));
    return;
  }
  const route = tc.routes[routeIndex];
  const served = state.served.get(routeIndex) ?? 0;
  let response;
  if (served >= route.responses.length) {
    if (!route.repeat_last) {
      state.failures.push(`route ${route.method} ${route.path} exhausted without repeat_last`);
      record.responseStatus = 501;
      state.requests.push(record);
      res.writeHead(501, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'unscripted', message: 'route exhausted' } }));
      return;
    }
    response = route.responses.at(-1);
  } else {
    response = route.responses[served];
    state.served.set(routeIndex, served + 1);
  }
  const headers = { ...(response.headers ?? {}) };
  const scriptedBody = resolveBody(response);
  record.responseStatus = response.status;
  record.responseHeaders = headers;
  record.scriptedBody = scriptedBody;
  state.requests.push(record);
  const bound = tc.harness?.cancel_after_task_reads ?? 0;
  const cancel = bound > 0 && path.includes('/tasks/') && state.requests.filter(seen => seen.path.includes('/tasks/')).length >= bound ? state.cancel : null;
  if (response.after_deadline === true) {
    record.pendingAt = Date.now();
    while (Date.now() <= state.deadline) await sleep(state.deadline + 5 - Date.now());
    // Attempt the actual terminal write even if the client's abort closed the socket.
    res.writeHead(response.status, headers);
    res.end(JSON.stringify(scriptedBody));
    record.attemptedAt = Date.now();
    return;
  }
  if (!writable(res)) return;
  res.writeHead(response.status, headers);
  if (response.sse) {
    for (const frame of response.sse.frames) res.write(frame);
    if (path.startsWith('/atp/v3/')) { state.openResponses.push(res); res.flushHeaders(); }
    else res.end();
  } else if (scriptedBody !== undefined) {
    res.end(JSON.stringify(scriptedBody));
  } else res.end();
  cancel?.();
}

async function startHarness(t, tc) {
  const state = { requests: [], ops: [], served: new Map(), failures: [], openResponses: [], cancel: null, handlers: [] };
  const server = createServer((req, res) => {
    res.on('error', () => { /* A deadline can close the socket while a held answer is written. */ });
    state.handlers.push(handleRequest(req, res, tc, state).catch(error => { state.failures.push(`handler failure: ${error.message}`); res.destroy(); }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const response of state.openResponses) response.destroy();
    server.closeAllConnections?.();
    server.close();
  });
  const controller = new AbortController();
  state.cancel = () => controller.abort(new DOMException('Caller cancelled the wait', 'AbortError'));
  const legacy = Boolean(tc.client.entry.id?.endsWith('Legacy'));
  const nativeTasks = !legacy && (tc.routes ?? []).some(route => (route.responses ?? []).some(response =>
    Object.keys(response.headers ?? {}).some(name => name.toLowerCase() === 'x-envai-extensions')));
  const client = new EnvaiClient({
    baseUrl: `http://127.0.0.1:${server.address().port}/api/v1`,
    apiKey: SYNTHETIC_KEY,
    ...(legacy ? { contractVersion: 2 } : { nativeTasks }),
    retry: { maxRetries: 0 },
    requestTimeoutMs: 10_000,
    streamConnectTimeoutMs: 10_000,
    onObservation: observation => { if (observation.kind === 'request.start') state.ops.push(OPERATION_ALIASES[observation.operation] ?? observation.operation); },
  });
  return { state, client, signal: controller.signal };
}

async function invokeOperation(tc, client, args) {
  switch (tc.client.entry.id) {
    case 'createApiKey': return { value: await client.createApiKey({ body: { name: args.name } }) };
    case 'listApiKeys': return { value: await client.listApiKeys({}) };
    case 'deleteApiKey': return { value: await client.deleteApiKey({ key_id: args.api_key_id }) };
    case 'uploadChatAttachment': {
      const file = new File([new Uint8Array(args.file.bytes).fill(0x78)], args.file.filename, { type: args.file.content_type });
      const body = { file };
      if ('mode' in args) body.mode = args.mode;
      return { value: await client.uploadChatAttachment({ workspace_id: args.workspace_id, chat_id: args.chat_id, idempotencyKey: args.idempotency_key, body }) };
    }
    case 'sendChatMessage': {
      const body = { message: args.message };
      if ('attachment_ids' in args) body.attachment_ids = args.attachment_ids;
      if ('anonymize' in args) body.anonymize = args.anonymize;
      if ('dictionary' in args) body.dictionary = args.dictionary;
      const params = { chat_id: args.chat_id, body };
      if ('idempotency_key' in args) params.idempotencyKey = args.idempotency_key;
      return { value: await client.sendChatMessage(params) };
    }
    case 'recoverChatDictionary': {
      const params = { chat_id: args.chat_id };
      if ('turn_id' in args) params.turn_id = args.turn_id;
      return { value: await client.recoverChatDictionary(params) };
    }
    case 'getCapabilities': return { value: await client.getCapabilities({}) };
    case 'getCapabilitiesLegacy': return { value: await client.getCapabilitiesLegacy({}) };
    case 'listWorkspaces': return { value: await client.listWorkspaces({}, { headers: { 'X-Envai-Project-Id': args.project_id } }) };
    default: throw new Error(`unsupported operation entry ${tc.client.entry.id}`);
  }
}

async function invokeStream(tc, client, args, signal) {
  // The corpus owns the cursor: the scripted after value and the explicit same-runtime resume
  // acknowledgement are passed through unchanged and the replay-gap detector stays enabled.
  const stream = client.events(args.chat_id, {
    after: args.after ?? 0,
    ...(args.resume ? { resume: args.resume } : {}),
    maxReconnects: 0,
    signal,
  });
  const events = [];
  const wanted = tc.expect.events?.length ?? 1;
  try {
    for await (const event of stream) {
      events.push(event);
      if (events.length >= wanted) break;
    }
  } finally { stream.close(); }
  return { events };
}

async function invokeWaiter(tc, { client, signal, state }, args) {
  const harness = tc.harness ?? {};
  const options = { pollIntervalMs: harness.poll_interval_ms ?? 10, timeoutMs: harness.timeout_ms ?? 2_000, signal };
  state.deadline = Date.now() + options.timeoutMs;
  if (tc.client.entry.mode === 'independent') return { value: await client.waitForIndependentJob(args.chat_id, args.task_id, options) };
  return { value: await client.resumeDelegatedJob(args.chat_id, args.task_id, { receipt: args.receipt, request: args.request ?? null }, options) };
}

async function invoke(tc, harness) {
  const args = argumentsFor(tc);
  switch (tc.client.entry.kind) {
    case 'operation': return await invokeOperation(tc, harness.client, args);
    case 'stream': return await invokeStream(tc, harness.client, args, harness.signal);
    case 'waiter': return await invokeWaiter(tc, harness, args);
    default: throw new Error(`unsupported client entry ${JSON.stringify(tc.client.entry)}`);
  }
}

function assertWire(tc, state) {
  const wire = tc.expect.wire;
  if (!wire) return;
  const requests = state.requests;
  if (wire.zero_wire) assert.equal(requests.length, 0, `${tc.id}: expected zero wire, recorded ${requests.length}`);
  // A deadline or a caller cancellation can abort a request after the transport started it and
  // before it reached the loopback server, so the observed operations may exceed the recorded ones.
  assert.ok(state.ops.length >= requests.length, `${tc.id}: ${state.ops.length} observed operations for ${requests.length} recorded requests`);
  for (const operation of state.ops) {
    if (wire.allowed_operations?.length) assert.ok(wire.allowed_operations.includes(operation), `${tc.id}: operation ${operation} is not allowed`);
    if (wire.forbidden_operations?.includes(operation)) assert.fail(`${tc.id}: forbidden operation ${operation} was sent`);
  }
  if (wire.max_task_reads !== undefined) {
    const reads = requests.filter((_, index) => state.ops[index] === 'getDetachedTask').length;
    assert.ok(reads <= wire.max_task_reads, `${tc.id}: ${reads} task reads exceed the bound ${wire.max_task_reads}`);
  }
}

function assertRequest(tc, state) {
  const request = tc.request;
  // The request block describes the call the case is about; its assertions are the authority.
  // A case whose SDK refuses locally scripts the request it must never send and carries no assertions.
  if (!request || !(request.assertions ?? []).length) return;
  const requests = state.requests;
  if (requests.length === 0) assert.fail(`${tc.id}: no request recorded for wire assertions`);
  const recorded = requests.at(-1);
  if (request.method) assert.equal(recorded.method, request.method, `${tc.id}: method`);
  if (request.path) assert.equal(recorded.path, request.path, `${tc.id}: path`);
  const header = name => recorded.headers[name.toLowerCase()];
  for (const assertion of request.assertions ?? []) {
    switch (assertion.kind) {
      case 'header_present': assert.ok(header(assertion.name), `${tc.id}: header ${assertion.name} missing`); break;
      case 'header_absent': assert.ok(!header(assertion.name), `${tc.id}: header ${assertion.name} present`); break;
      case 'header_equals': assert.equal(header(assertion.name), assertion.value, `${tc.id}: header ${assertion.name}`); break;
      case 'query_present': assert.ok(recorded.query.has(assertion.name), `${tc.id}: query ${assertion.name} missing`); break;
      case 'query_absent': assert.ok(!recorded.query.has(assertion.name), `${tc.id}: query ${assertion.name} present`); break;
      case 'query_equals': assert.equal(recorded.query.get(assertion.name), assertion.value, `${tc.id}: query ${assertion.name}`); break;
      case 'multipart_part_present':
        assert.ok((recorded.parts[assertion.name] ?? []).length > 0 || (recorded.files[assertion.name] ?? []).length > 0, `${tc.id}: multipart part ${assertion.name} missing`);
        break;
      case 'multipart_part_absent':
        assert.ok(!(recorded.parts[assertion.name] ?? []).length && !(recorded.files[assertion.name] ?? []).length, `${tc.id}: multipart part ${assertion.name} present`);
        break;
      case 'multipart_part_equals': {
        const values = recorded.parts[assertion.name] ?? [];
        assert.deepEqual(values, [assertion.value], `${tc.id}: multipart part ${assertion.name}`);
        break;
      }
      case 'json_field_present':
      case 'json_field_absent':
      case 'json_field_equals': {
        let document;
        try { document = JSON.parse(recorded.body.toString('utf8')); } catch { assert.fail(`${tc.id}: request body is not JSON`); }
        const found = pointer(document, assertion.pointer.replace(/^\//, '').split('/').join('.'));
        if (assertion.kind === 'json_field_present') assert.ok(found.present, `${tc.id}: json field ${assertion.pointer} missing`);
        else if (assertion.kind === 'json_field_absent') assert.ok(!found.present, `${tc.id}: json field ${assertion.pointer} present`);
        else assert.ok(found.present && equal(found.value, assertion.value), `${tc.id}: json field ${assertion.pointer} = ${JSON.stringify(found.value)}`);
        break;
      }
      default: assert.fail(`${tc.id}: unsupported assertion kind ${assertion.kind}`);
    }
  }
}

function assertResult(tc, state, value) {
  const expect = tc.expect;
  if (!expect.match?.length && !expect.present?.length && !expect.absent?.length && !expect.response_headers?.length) return;
  for (const match of expect.match ?? []) {
    const found = pointer(value, match.path);
    assert.ok(found.present && equal(found.value, match.equals), `${tc.id}: result ${match.path} = ${JSON.stringify(found.value)}, want ${JSON.stringify(match.equals)}`);
  }
  for (const path of expect.present ?? []) assert.ok(pointer(value, path).present, `${tc.id}: result ${path} must be present`);
  for (const path of expect.absent ?? []) assert.ok(!pointer(value, path).present, `${tc.id}: result ${path} must be absent`);
  for (const header of expect.response_headers ?? []) {
    const recorded = state.requests.at(-1);
    const actual = Object.entries(recorded.responseHeaders).find(([name]) => name.toLowerCase() === header.name.toLowerCase())?.[1];
    assert.equal(actual, header.equals, `${tc.id}: response header ${header.name}`);
  }
}

function assertEvents(tc, events) {
  const expected = tc.expect.events ?? [];
  if (!expected.length) return;
  assert.equal(events.length, expected.length, `${tc.id}: decoded ${events.length} events, want ${expected.length}`);
  for (const [index, want] of expected.entries()) {
    const event = events[index];
    assert.equal(want.index, index, `${tc.id}: event ${index} index`);
    assert.equal(event.known, want.typed, `${tc.id}: event ${index} typed=${event.known}, want ${want.typed}`);
    for (const match of want.match ?? []) {
      const found = pointer(event, match.path);
      assert.ok(found.present && equal(found.value, match.equals), `${tc.id}: event ${index} ${match.path} = ${JSON.stringify(found.value)}, want ${JSON.stringify(match.equals)}`);
    }
    if (!('inner_typed_event' in want)) continue;
    const envelope = taskEventEnvelope(event);
    assert.ok(envelope, `${tc.id}: event ${index} is not a task.event wrapper`);
    const inner = taskEventInner(event);
    assert.deepEqual(inner.payload, envelope.event_payload, `${tc.id}: preserve inner payload`);
    if (want.inner_typed_event === 'agent.artifact.mutation') {
      for (const field of ['operation', 'path', 'artifact_id']) {
        const expected = want.match.find(match => match.path === `data.event_payload.${field}`);
        assert.equal(inner.payload[field], expected.equals, `${tc.id}: decoded ${field}`);
      }
    }
    if (want.inner_typed_event === null) {
      assert.equal(inner.typed, false, `${tc.id}: event ${index} inner type ${inner.type} must stay unknown`);
      assert.equal(inner.type, envelope.event_type, `${tc.id}: event ${index} inner type`);
      continue;
    }
    assert.equal(inner.typed, true, `${tc.id}: event ${index} inner type ${inner.type} must be typed`);
    assert.equal(inner.type, want.inner_typed_event, `${tc.id}: event ${index} inner typed event`);
  }
}

function assertError(tc, state, error) {
  const want = tc.expect.error;
  assert.ok(want, `${tc.id}: error expectation missing`);
  assert.ok(error, `${tc.id}: expected ${want.category} error`);
  const { category, detail } = classify(error);
  assert.equal(category, want.category, `${tc.id}: error category ${category} (${error?.message}), want ${want.category}`);
  if (want.must_not_send_request) assert.equal(state.requests.length, 0, `${tc.id}: local refusal sent ${state.requests.length} requests`);
  if (want.http_status !== undefined) assert.equal(detail.status, want.http_status, `${tc.id}: http status`);
  if (want.error_type !== undefined) assert.equal(detail.type, want.error_type, `${tc.id}: error type`);
  if (want.error_code !== undefined) assert.equal(detail.code, want.error_code, `${tc.id}: error code`);
  if (want.reason !== undefined) assert.equal(normalizeReason(detail.reason), normalizeReason(want.reason), `${tc.id}: reason`);
  if (want.classification !== undefined) assert.equal(detail.type, want.classification, `${tc.id}: classification`);
  if (want.classification_derived_from === 'http_status') {
    // The classification may only come from the status: the surfaced error must carry the scripted
    // status and no server field may decide or accompany it.
    assert.equal(detail.status, want.http_status, `${tc.id}: classification must derive from the HTTP status`);
  }
  for (const field of want.must_not_surface ?? []) {
    const name = field.replace(/^error\./, '');
    const scripted = state.requests.at(-1)?.scriptedBody?.error?.[name];
    const surfaced = name === 'message' ? error.message : error[name];
    const hidden = surfaced === null || surfaced === undefined
      || (typeof scripted === 'string' && scripted !== '' && !String(surfaced).includes(scripted));
    assert.ok(hidden, `${tc.id}: ${field} must not surface (got ${JSON.stringify(surfaced)})`);
  }
  if (want.outcome_unknown) assert.ok(category === 'timeout' || category === 'cancelled', `${tc.id}: outcome_unknown requires timeout or cancelled, got ${category}`);
}

async function runCase(t, tc) {
  const harness = await startHarness(t, tc);
  const { state } = harness;
  let outcome;
  let error;
  try { outcome = await invoke(tc, harness); }
  catch (caught) { error = caught; }
  const settledAt = Date.now();
  await Promise.all(state.handlers);
  assert.deepEqual(state.failures, [], `${tc.id}: harness failures`);
  if (tc.id === 'independent.timeout.terminal_after_deadline') {
    assert.equal(error?.name, 'TimeoutError');
    assert.ok(settledAt >= state.deadline, 'waiter stopped before its deadline');
    assert.deepEqual(state.ops, ['getCapabilities', 'getDetachedTask', 'getDetachedTask']);
    assert.deepEqual(state.requests.map(r => [r.method, r.path, r.query.toString(), r.body.length]), [
      ['GET', '/atp/v3/capabilities', '', 0], ['GET', tc.request.path, '', 0], ['GET', tc.request.path, '', 0],
    ]);
    const [, first, second] = state.requests;
    assert.equal(first.scriptedBody.status, 'running');
    assert.equal(second.scriptedBody.status, 'completed');
    assert.ok(second.pendingAt < state.deadline, 'second read must be in flight before expiry');
    assert.ok(second.attemptedAt > state.deadline, 'terminal write must follow expiry');
  }
  assertWire(tc, state);
  assertRequest(tc, state);
  if (tc.expect.outcome === 'error') { assertError(tc, state, error); return; }
  assert.equal(error, undefined, `${tc.id}: unexpected error ${error?.message}`);
  if (outcome.events) assertEvents(tc, outcome.events);
  else assertResult(tc, state, outcome.value);
}

test('frozen shared corpus identity', () => {
  assert.equal(createHash('sha256').update(corpusBytes).digest('hex'), CORPUS_SHA256);
  assert.equal(corpus.corpus_id, 'sdk-parity-accepted');
  assert.equal(corpus.revision, 3);
  assert.equal(corpus.frozen, true);
  assert.equal(corpus.server_pin, SERVER_PIN);
  assert.equal(corpus.cases.length, CASE_COUNT);
});

test('taskEventInner rejects an invalid artifact mutation operation from SSE', async t => {
  const tc = structuredClone(corpus.cases.find(item => item.id === 'sse.task_event.artifact_mutation.created'));
  const { frames } = tc.routes[1].responses[0].sse;
  const wrapper = JSON.parse(frames[0].slice('data: '.length));
  wrapper.data.event_payload.operation = 'not-an-action';
  frames[0] = `data: ${JSON.stringify(wrapper)}\n\n`;

  const harness = await startHarness(t, tc);
  const { events: [outer] } = await invoke(tc, harness);
  assert.equal(outer.known, true);
  assert.equal(outer.type, 'task.event');
  assert.deepEqual(taskEventEnvelope(outer), wrapper.data);
  assert.equal(outer.data.event_type, 'agent.artifact.mutation');
  assert.throws(() => taskEventInner(outer), ProtocolError);
  assert.deepEqual(harness.state.failures, []);
  assert.deepEqual(harness.state.requests.map(r => [r.method, r.target]), [
    ['GET', `/api/v1/atp/v3/chats/${constants.chat_id}/events?after=0`],
  ]);
});

// Supplemental receipt-only checks do not change the frozen cases or their accounting.
for (const origin of ['empty', 'missing', 'valid', 'valid without target']) {
  test(`receipt-only delegated resume: ${origin} origin`, async t => {
    const tc = structuredClone(corpus.cases.find(item => item.id === 'delegated.poll.resume_without_request'));
    const [discovery, task] = tc.routes;
    const document = resolveBody(discovery.responses[0]);
    discovery.responses[0].body = { ...document, features: [...document.features, 'independent_jobs'] };
    delete discovery.responses[0].body_ref;
    const snapshot = task.responses[0].body;
    if (origin === 'empty') snapshot.origin_turn_id = '';
    if (origin === 'missing') delete snapshot.origin_turn_id;
    if (origin === 'valid without target') delete snapshot.target_chat_id;
    const harness = await startHarness(t, tc);
    const pending = invoke(tc, harness);
    if (origin.startsWith('valid')) assert.deepEqual((await pending).value, snapshot);
    else await assert.rejects(pending, ProtocolError);
    assert.deepEqual(harness.state.failures, []);
    assert.deepEqual(harness.state.ops, ['getCapabilities', 'getDetachedTask']);
    assert.deepEqual(harness.state.requests.map(r => [r.method, r.path]), [['GET', discovery.path], ['GET', task.path]]);
  });
}

test('resumeDelegatedJob: independent_jobs alone cannot authorize a task read', async t => {
  const tc = structuredClone(corpus.cases.find(item => item.id === 'delegated.poll.resume_without_request'));
  const [discovery] = tc.routes;
  discovery.responses[0].body_ref = 'capability_documents/isolated_independent_only';
  const harness = await startHarness(t, tc);
  await assert.rejects(invoke(tc, harness), CompatibilityError);
  assert.deepEqual(harness.state.failures, []);
  assert.deepEqual(harness.state.ops, ['getCapabilities']);
  assert.deepEqual(harness.state.requests.map(r => [r.method, r.path]), [['GET', discovery.path]]);
});

test('resumeDelegatedJob: completed snapshot changes only task_id', async t => {
  const tc = structuredClone(corpus.cases.find(item => item.id === 'delegated.poll.resume_without_request'));
  const [discovery, task] = tc.routes;
  task.responses[0].body.task_id = constants.result_turn_id;
  const harness = await startHarness(t, tc);
  await assert.rejects(invoke(tc, harness), ProtocolError);
  assert.deepEqual(harness.state.failures, []);
  assert.deepEqual(harness.state.ops, ['getCapabilities', 'getDetachedTask']);
  assert.deepEqual(harness.state.requests.map(r => [r.method, r.path]), [['GET', discovery.path], ['GET', task.path]]);
});

// Unlike durable resume, these waiters subscribe to the target before polling the origin.
for (const method of ['delegateAndWait', 'waitForDelegatedJob']) {
  for (const scenario of ['omitted target', 'conflicting target', 'empty origin', 'different origin']) {
    test(`SSE ${method}: ${scenario}`, async t => {
      const admitting = method === 'delegateAndWait';
      const base = corpus.cases.find(tc => tc.id === 'delegated.poll.resume_without_request');
      const { chat_id: origin, receipt } = argumentsFor(base);
      const request = { workspace_id: constants.workspace_id, event_id: 'job-1', origin_turn_id: constants.origin_turn_id, target_chat_id: receipt.target_chat_id, prompt: 'Work' };
      const [discovery, task] = structuredClone(base.routes);
      const document = resolveBody(discovery.responses[0]);
      // Allow originless independent jobs through the generic task reader. The delegated poll must reject them.
      discovery.responses[0].body = { ...document, features: [...document.features, 'detached_background', 'independent_jobs'] };
      delete discovery.responses[0].body_ref;
      discovery.repeat_last = true;
      const snapshot = task.responses[0].body;
      snapshot.origin_turn_id = request.origin_turn_id;
      if (scenario === 'omitted target') delete snapshot.target_chat_id;
      if (scenario === 'conflicting target') snapshot.target_chat_id = origin;
      if (scenario === 'empty origin') snapshot.origin_turn_id = '';
      if (scenario === 'different origin') snapshot.origin_turn_id = constants.turn_id;

      const headers = discovery.responses[0].headers;
      const ping = event('ping', 0, { v: 3, chat_id: receipt.target_chat_id });
      const stream = { method: 'GET', path: `/atp/v3/chats/${receipt.target_chat_id}/events`, responses: [{
        status: 200, headers: { ...headers, 'Content-Type': 'text/event-stream' }, sse: { frames: [`data: ${JSON.stringify(ping)}\n\n`] },
      }] };
      const admission = { method: 'POST', path: `/atp/v3/chats/${origin}/delegations`, responses: [{ status: 202, headers, body: receipt }] };
      const routes = [discovery, stream, ...(admitting ? [admission] : []), task];
      const { client, state } = await startHarness(t, { ...base, routes });
      const options = { timeoutMs: 2000, maxReconnects: 0 };
      const pending = admitting ? client.delegateAndWait(origin, request, options) : client.waitForDelegatedJob(origin, receipt, options);
      if (scenario === 'omitted target' || (!admitting && scenario === 'different origin')) {
        assert.deepEqual(await pending, admitting ? { receipt, task: snapshot } : snapshot);
      } else {
        await assert.rejects(pending, { name: 'ProtocolError', message: 'Task snapshot changed delegated job identity' });
      }
      assert.deepEqual(state.failures, []);
      assert.deepEqual(state.ops, ['getCapabilities', 'streamChatEvents', ...(admitting ? ['getCapabilities', 'delegateToTeam'] : []), 'getCapabilities', 'getDetachedTask']);
      const discoveryRead = ['GET', '/atp/v3/capabilities', '', null];
      assert.deepEqual(state.requests.map(r => [r.method, r.path, r.query.toString(), r.body.length ? JSON.parse(r.body) : null]), [
        discoveryRead, ['GET', stream.path, 'after=0', null],
        ...(admitting ? [discoveryRead, ['POST', admission.path, '', request]] : []),
        discoveryRead, ['GET', `/atp/v3/chats/${origin}/tasks/${receipt.task_id}`, '', null],
      ]);
      for (const r of state.requests) {
        assert.equal(r.headers['x-envai-contract-version'], '3');
        assert.equal(r.headers['x-envai-extensions'], 'native-tasks-v1');
      }
    });
  }
}

const consumed = new Set();
for (const tc of corpus.cases) {
  test(`corpus case ${tc.id}`, async t => {
    consumed.add(tc.id);
    await runCase(t, tc);
  });
}

test('every frozen corpus case id was consumed', () => {
  assert.equal(consumed.size, CASE_COUNT);
  for (const tc of corpus.cases) assert.ok(consumed.has(tc.id), `case ${tc.id} was never consumed`);
});
