import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { EnvaiClient } from '../dist/index.js';
import { capabilities } from './helpers.mjs';

// The attachment upload is built from the file and the mode the transport captured, so the parts
// on the wire are exactly the parts the capability gate and the echo check decided on. Every case
// runs against an ordinary loopback server with synthetic identifiers and a synthetic key: no
// injected fetch, no external service and no exploit, only benign getter-backed caller bodies.

const original = JSON.parse(readFileSync(new URL('../testdata/chat-attachments/original-ready.json', import.meta.url))).data;
const protectedAttachment = { ...original, conversion: { ...original.conversion, status: 'completed' }, mode: 'protected_text' };
const NATIVE_FEATURES = ['chat_attachments', 'chat_attachment_originals'];
const PROTECTED_FEATURES = [...NATIVE_FEATURES, 'chat_attachment_protected_text'];
const KEY = 'synthetic-key';
const uploadParams = { workspace_id: original.workspace_id, chat_id: original.chat_id };
const pdf = () => new File(['%PDF-1.7 synthetic'], 'notes.pdf', { type: 'application/pdf' });

async function startServer(t, features) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const path = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/api\/v1/, '');
    const headers = { 'content-type': 'application/json', 'X-Envai-Contract-Version': req.headers['x-envai-contract-version'] ?? '3' };
    const record = { method: req.method, path, parts: {}, files: {} };
    const contentType = req.headers['content-type'] ?? '';
    if (contentType.startsWith('multipart/form-data')) {
      const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
      for (const [name, value] of form) {
        if (typeof value === 'string') (record.parts[name] ??= []).push(value);
        else (record.files[name] ??= []).push({ name: value.name, text: await value.text() });
      }
    }
    requests.push(record);
    if (path.endsWith('/capabilities')) {
      res.writeHead(200, headers);
      res.end(JSON.stringify({ ...capabilities, features }));
      return;
    }
    // A request without a mode part stores the native default and answers without a mode, exactly
    // like the server the contract describes; only a protected_text part is echoed back.
    res.writeHead(202, headers);
    res.end(JSON.stringify({ data: record.parts.mode?.[0] === 'protected_text' ? protectedAttachment : original }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/api/v1` };
}

const upload = (baseUrl, body, idempotencyKey) => new EnvaiClient({ baseUrl, apiKey: KEY, retry: { maxRetries: 0 } })
  .uploadChatAttachment({ ...uploadParams, idempotencyKey, body });

// Strict validation reads the request body too, so it must decide on the same captured parts the
// capability gate and the multipart body use instead of reading the caller's accessors again.
const strictUpload = (baseUrl, body, idempotencyKey) => new EnvaiClient({ baseUrl, apiKey: KEY, retry: { maxRetries: 0 }, strictValidation: true })
  .uploadChatAttachment({ ...uploadParams, idempotencyKey, body });

test('an inherited mode getter is read once and is the mode the wire carries', async t => {
  const { requests, baseUrl } = await startServer(t, PROTECTED_FEATURES);
  let reads = 0;
  const body = Object.create({ get mode() { reads++; return 'protected_text'; } });
  body.file = pdf();
  const uploaded = await upload(baseUrl, body, 'idem-inherited-getter');
  assert.equal(uploaded.mode, 'protected_text');
  assert.equal(reads, 1, 'the mode is evaluated exactly once');
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].parts, { mode: ['protected_text'] });
  assert.deepEqual(posted[0].files, { file: [{ name: 'notes.pdf', text: '%PDF-1.7 synthetic' }] });
});

test('an own mode getter that changes between reads cannot change what is sent', async t => {
  const { requests, baseUrl } = await startServer(t, PROTECTED_FEATURES);
  let reads = 0;
  const body = { file: pdf(), get mode() { reads++; return reads === 1 ? 'protected_text' : 'native'; } };
  const uploaded = await upload(baseUrl, body, 'idem-changing-getter');
  assert.equal(uploaded.mode, 'protected_text');
  assert.equal(reads, 1, 'the mode is evaluated exactly once');
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].parts, { mode: ['protected_text'] });
});

test('an unsupported own part is refused before any wire instead of being serialized', async t => {
  const { requests, baseUrl } = await startServer(t, NATIVE_FEATURES);
  const body = { file: pdf(), mode: 'native', purpose: 'unsupported' };
  await assert.rejects(upload(baseUrl, body, 'idem-unsupported-part'), TypeError);
  assert.deepEqual(requests, [], 'no capability preflight and no upload');
});

test('an unsupported inherited part never reaches the wire', async t => {
  const { requests, baseUrl } = await startServer(t, NATIVE_FEATURES);
  const body = Object.create({ get purpose() { return 'unsupported'; } });
  body.file = pdf();
  const uploaded = await upload(baseUrl, body, 'idem-inherited-part');
  assert.equal(uploaded.attachment_id, original.attachment_id);
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].parts, {}, 'no mode part and no unsupported part');
  assert.deepEqual(posted[0].files, { file: [{ name: 'notes.pdf', text: '%PDF-1.7 synthetic' }] });
});

test('repeated part forms are refused before any wire', async t => {
  const { requests, baseUrl } = await startServer(t, PROTECTED_FEATURES);
  for (const body of [
    { file: [pdf(), pdf()], mode: 'native' },
    { file: pdf(), mode: ['native', 'protected_text'] },
    { file: pdf(), mode: 'protected_text', 'mode[]': 'native' },
  ]) {
    await assert.rejects(upload(baseUrl, body, 'idem-repeated-part'), TypeError);
  }
  assert.deepEqual(requests, [], 'no capability preflight and no upload');
});

test('strict validation reads an own mode getter once and the wire carries the validated mode', async t => {
  const { requests, baseUrl } = await startServer(t, PROTECTED_FEATURES);
  let reads = 0;
  const body = { file: pdf(), get mode() { reads++; return reads === 1 ? 'protected_text' : 'native'; } };
  const uploaded = await strictUpload(baseUrl, body, 'idem-strict-own-mode-getter');
  assert.equal(reads, 1, 'the mode is evaluated exactly once, by the capture alone');
  assert.equal(uploaded.mode, 'protected_text');
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].parts, { mode: ['protected_text'] });
});

test('strict validation reads an own file getter once and the wire carries the validated file', async t => {
  const { requests, baseUrl } = await startServer(t, NATIVE_FEATURES);
  let reads = 0;
  const body = { get file() { reads++; return reads === 1 ? pdf() : new File(['%PDF-1.7 changed'], 'other.pdf', { type: 'application/pdf' }); } };
  const uploaded = await strictUpload(baseUrl, body, 'idem-strict-own-file-getter');
  assert.equal(reads, 1, 'the file is evaluated exactly once, by the capture alone');
  assert.equal(uploaded.attachment_id, original.attachment_id);
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].parts, {});
  assert.deepEqual(posted[0].files, { file: [{ name: 'notes.pdf', text: '%PDF-1.7 synthetic' }] });
});

test('strict validation validates the captured inherited file and sends it', async t => {
  const { requests, baseUrl } = await startServer(t, NATIVE_FEATURES);
  let reads = 0;
  const body = Object.create({ get file() { reads++; return pdf(); } });
  const uploaded = await strictUpload(baseUrl, body, 'idem-strict-inherited-file');
  assert.equal(reads, 1, 'the inherited file is evaluated exactly once, by the capture alone');
  assert.equal(uploaded.attachment_id, original.attachment_id);
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].files, { file: [{ name: 'notes.pdf', text: '%PDF-1.7 synthetic' }] });
});

test('strict validation validates the captured inherited mode and sends it', async t => {
  const { requests, baseUrl } = await startServer(t, PROTECTED_FEATURES);
  let reads = 0;
  const body = Object.create({ get mode() { reads++; return 'protected_text'; } });
  body.file = pdf();
  const uploaded = await strictUpload(baseUrl, body, 'idem-strict-inherited-mode');
  assert.equal(reads, 1, 'the inherited mode is evaluated exactly once, by the capture alone');
  assert.equal(uploaded.mode, 'protected_text');
  const posted = requests.filter(request => request.method === 'POST');
  assert.equal(posted.length, 1, 'one upload and no retry');
  assert.deepEqual(posted[0].parts, { mode: ['protected_text'] });
});

test('strict validation refuses an unsupported own part before it reads the body', async t => {
  const { requests, baseUrl } = await startServer(t, NATIVE_FEATURES);
  const body = { file: pdf(), mode: 'native', purpose: 'unsupported' };
  await assert.rejects(strictUpload(baseUrl, body, 'idem-strict-unsupported-part'), TypeError);
  assert.deepEqual(requests, [], 'no capability preflight and no upload');
});
