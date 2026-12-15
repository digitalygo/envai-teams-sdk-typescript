import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EnvaiClient, CompatibilityError, ProtocolError, ServerError, operations } from '../dist/index.js';
import { json, capabilities, chatId, turnId } from './helpers.mjs';

// Regressions for the three evidenced findings of the security review of the candidate snapshot.
// Every case uses ordinary local responses: no network, no exploit and no private transport.

const original = JSON.parse(readFileSync(new URL('../testdata/chat-attachments/original-ready.json', import.meta.url))).data;
const attachmentId = original.attachment_id;
const protectedAttachment = { ...original, conversion: { ...original.conversion, status: 'completed' }, mode: 'protected_text' };
const nativeFeatures = ['chat_attachments', 'chat_attachment_originals'];
const uploadParams = { workspace_id: original.workspace_id, chat_id: original.chat_id };
const pdf = () => new File(['%PDF-1.7 synthetic'], 'notes.pdf', { type: 'application/pdf' });

function uploadClient(features, answer) {
  const requests = [];
  const client = new EnvaiClient({
    baseUrl: 'https://attachments.test', apiKey: 'synthetic-key', retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      if (new URL(url).pathname.endsWith('/capabilities')) { requests.push({ kind: 'capabilities' }); return json({ ...capabilities, features }); }
      requests.push({ kind: 'upload', mode: init.body instanceof FormData ? init.body.get('mode') : undefined });
      return answer();
    },
  });
  return { client, requests };
}

function turnClient(features, answer, mutate) {
  const posted = [];
  const client = new EnvaiClient({
    baseUrl: 'https://turns.test', apiKey: 'synthetic-key', retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      if (new URL(url).pathname.endsWith('/capabilities')) { mutate?.(); return json({ ...capabilities, features }); }
      posted.push(JSON.parse(init.body));
      return answer();
    },
  });
  return { client, posted };
}

// 1. An explicit protected_text upload: pinned by docs/guides/chat-attachments.md:81 and :115.

test('an explicit protected_text upload needs chat_attachment_protected_text before any multipart POST', async () => {
  for (const features of [
    nativeFeatures,
    [...nativeFeatures, 'chat_attachment_ocr_pii', 'chat_attachment_direct_text_pii'],
    { chat_attachments: true, chat_attachment_originals: true, chat_attachment_protected_text: false },
  ]) {
    const { client, requests } = uploadClient(features, () => json({ data: protectedAttachment }, 202));
    await assert.rejects(client.uploadChatAttachment({ ...uploadParams, idempotencyKey: 'idem-protected', body: { file: pdf(), mode: 'protected_text' } }), CompatibilityError);
    assert.deepEqual(requests.map(request => request.kind), ['capabilities']);
  }
});

test('an explicit protected_text upload is unconfirmed without the exact mode echo and is never retried or downgraded', async () => {
  for (const answer of [
    () => json({ data: original }, 202),
    () => json({ data: { ...protectedAttachment, mode: 'native' } }, 202),
    () => json({ data: { ...protectedAttachment, mode: 'PROTECTED_TEXT' } }, 202),
    () => json({ data: { ...protectedAttachment, mode: true } }, 202),
    () => json({ ...protectedAttachment }, 202),
  ]) {
    const { client, requests } = uploadClient([...nativeFeatures, 'chat_attachment_protected_text'], answer);
    await assert.rejects(client.uploadChatAttachment({ ...uploadParams, idempotencyKey: 'idem-protected', body: { file: pdf(), mode: 'protected_text' } }),
      error => error instanceof ProtocolError && error.raw === undefined);
    const uploads = requests.filter(request => request.kind === 'upload');
    assert.deepEqual(uploads, [{ kind: 'upload', mode: 'protected_text' }], 'one upload, no retry and no downgrade to native');
  }
});

test('an explicit protected_text upload with the capability and the exact echo is accepted', async () => {
  const { client, requests } = uploadClient([...nativeFeatures, 'chat_attachment_protected_text'], () => json({ data: protectedAttachment }, 202));
  const uploaded = await client.uploadChatAttachment({ ...uploadParams, idempotencyKey: 'idem-protected', body: { file: pdf(), mode: 'protected_text' } });
  assert.equal(uploaded.mode, 'protected_text');
  assert.deepEqual(requests.map(request => request.kind), ['capabilities', 'upload']);
});

test('native uploads are unchanged: no protected capability is required and no mode echo is expected', async () => {
  for (const body of [{ file: pdf() }, { file: pdf(), mode: 'native' }]) {
    const { client, requests } = uploadClient(nativeFeatures, () => json({ data: original }, 202));
    assert.deepEqual(await client.uploadChatAttachment({ ...uploadParams, idempotencyKey: 'idem-native', body }), original);
    assert.deepEqual(requests.map(request => request.kind), ['capabilities', 'upload']);
  }
});

// 2. The attachment ids of the exact serialized body decide every gate and correlation.

test('the protected resolver gate uses the serialized attachment ids even when the caller mutates its array mid-flight', async () => {
  const ids = [attachmentId];
  const { client, posted } = turnClient(['chat_attachments', 'pii_anonymization'],
    () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: [] }, 202),
    () => { ids.length = 0; });
  await assert.rejects(client.sendChatMessage({ chat_id: chatId, idempotencyKey: 'idem-mutated-gate', body: { message: 'read this', anonymize: true, attachment_ids: ids } }), CompatibilityError);
  assert.deepEqual(posted, [], 'a protected turn with attachments is never sent without an advertised resolver');
});

test('acceptance correlation uses the serialized attachment ids even when the caller mutates its array mid-flight', async () => {
  const features = ['chat_attachments', 'pii_anonymization', 'chat_attachment_ocr_pii'];
  const first = [attachmentId];
  const mutated = turnClient(features, () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: ['catt_other'] }, 202), () => { first[0] = 'catt_other'; });
  await assert.rejects(mutated.client.sendChatMessage({ chat_id: chatId, idempotencyKey: 'idem-mutated-echo', body: { message: 'read this', anonymize: true, attachment_ids: first } }),
    error => error instanceof ProtocolError && error.raw === undefined);
  assert.deepEqual(mutated.posted, [{ message: 'read this', anonymize: true, attachment_ids: [attachmentId] }]);

  const second = [attachmentId];
  const honest = turnClient(features, () => json({ status: 'accepted', turn_id: turnId, anonymize: true, attachment_ids: [attachmentId] }, 202), () => { second.push('catt_other'); });
  const accepted = await honest.client.sendChatMessage({ chat_id: chatId, idempotencyKey: 'idem-honest-echo', body: { message: 'read this', anonymize: true, attachment_ids: second } });
  assert.deepEqual(accepted.attachment_ids, [attachmentId]);
  assert.deepEqual(honest.posted, [{ message: 'read this', anonymize: true, attachment_ids: [attachmentId] }]);
});

test('a protected turn with attachments keeps requiring Idempotency-Key and classifies a failure from the status alone', async () => {
  const unkeyed = turnClient(['chat_attachments', 'pii_anonymization', 'chat_attachment_ocr_pii'], () => { throw Error('must not send'); });
  await assert.rejects(unkeyed.client.sendChatMessage({ chat_id: chatId, body: { message: 'read this', anonymize: true, attachment_ids: [attachmentId] } }), /Idempotency-Key/);
  assert.deepEqual(unkeyed.posted, []);

  const ids = [attachmentId];
  const hostile = { type: 'leaked_type', code: 'catt_other', message: 'Synthetic City', details: { '[CITY_1]': 'Synthetic City' } };
  const failing = turnClient(['chat_attachments', 'pii_anonymization', 'chat_attachment_ocr_pii'], () => json({ error: hostile }, 503), () => { ids.length = 0; });
  await assert.rejects(failing.client.sendChatMessage({ chat_id: chatId, idempotencyKey: 'idem-protected-503', body: { message: 'read this', anonymize: true, attachment_ids: ids } }),
    error => error instanceof ServerError && error.httpStatus === 503 && error.type === 'server_error' && error.code === null && error.details === null
      && error.message === 'HTTP 503' && !JSON.stringify(error).includes('Synthetic City') && !JSON.stringify(error).includes('leaked_type'));
  assert.equal(failing.posted.length, 1, 'a protected failure is never retried');
});

// 3. The waiter-only raw task read is not reachable through public options.

const nativeAck = { 'X-Envai-Extensions': 'native-tasks-v1' };

function taskClient(features, answer) {
  const reads = [];
  const client = new EnvaiClient({
    baseUrl: 'https://tasks.test', apiKey: 'synthetic-key', nativeTasks: true, retry: { maxRetries: 0 },
    fetch: async (url, init) => {
      if (new URL(url).pathname.endsWith('/capabilities')) return json({ ...capabilities, features }, 200, nativeAck);
      reads.push({ path: new URL(url).pathname, method: init.method });
      return answer();
    },
  });
  return { client, reads };
}

test('passing a waiter capability through public options cannot reach the raw task read', async () => {
  const raw = { task_id: 'other-task', status: 'not-a-status', origin_turn_id: '' };
  const { client, reads } = taskClient(['independent_jobs'], () => json(raw, 200, nativeAck));
  for (const options of [
    { taskReadCapability: 'independent_jobs' },
    { taskReadCapability: 'delegated_job_lifecycle' },
    { taskReadCapability: 'independent_jobs', headers: {} },
  ]) {
    await assert.rejects(client.getDetachedTask({ chat_id: chatId, task_id: 'task' }, options), TypeError);
  }
  assert.deepEqual(reads, [], 'a reserved option never reaches the wire');
});

test('unknown public options never bypass the detached-task gate or the contract schema', async () => {
  const raw = { task_id: 'other-task', status: 'not-a-status', origin_turn_id: '' };
  const { client, reads } = taskClient(['independent_jobs'], () => json(raw, 200, nativeAck));
  for (const options of [{ token: 'independent_jobs' }, { waiter: true }, { taskRead: 'independent_jobs' }]) {
    await assert.rejects(client.getDetachedTask({ chat_id: chatId, task_id: 'task' }, options), CompatibilityError);
  }
  assert.deepEqual(reads, []);
});

test('the waiter-only raw read is a separate token-guarded path that rejects a forged token', async () => {
  const requests = [];
  const client = new EnvaiClient({ baseUrl: 'https://tasks.test', fetch: async url => { requests.push(new URL(url).pathname); return json(capabilities); } });
  assert.equal(typeof client.transport.readWaiterTask, 'function');
  const params = { chat_id: chatId, task_id: 'task' };
  for (const token of [Symbol('forged'), 'envai.waiterTaskRead', undefined, null]) {
    await assert.rejects(client.transport.readWaiterTask(operations.getDetachedTask, params, 'independent_jobs', {}, token), TypeError);
  }
  assert.deepEqual(requests, [], 'a forged token never reaches the wire');
});

test('the waiter keeps its dedicated raw read, its own capability and its full identity rules', async () => {
  const terminal = { task_id: 'task', origin_turn_id: '', target_chat_id: chatId, status: 'completed', output: 'FINAL' };
  const { client, reads } = taskClient(['independent_jobs'], () => json(terminal, 200, nativeAck));
  const snapshot = await client.waitForIndependentJob(chatId, 'task', { pollIntervalMs: 1, timeoutMs: 500 });
  assert.equal(snapshot.output, 'FINAL');
  assert.deepEqual(reads.map(read => read.method), ['GET']);
  const mismatch = taskClient(['independent_jobs'], () => json({ ...terminal, target_chat_id: 'cht_other' }, 200, nativeAck));
  await assert.rejects(mismatch.client.waitForIndependentJob(chatId, 'task', { pollIntervalMs: 1, timeoutMs: 500 }),
    error => error instanceof ProtocolError && error.message === 'Independent job snapshot changed execution identity');
});
