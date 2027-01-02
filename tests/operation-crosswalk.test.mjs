import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { EnvaiClient, operations } from '../dist/index.js';

// Per-operation crosswalk against the shared inventory (evidence/operations.json): every one of
// the 93 common operation ids is a callable public method of this SDK, resolves to the pinned
// method and path, and carries the credential the pinned server actually accepts for it.
// The three session-only API key operations are refused before any transport work.
const inventoryBytes = readFileSync(new URL('../testdata/parity/operations.json', import.meta.url));
const INVENTORY_SHA256 = '0124990525820cb4c4e0c168d7555ea83549c7f68cea8384c61b1d7ebcde532d';
const inventory = JSON.parse(inventoryBytes.toString('utf8'));
const API_KEY = 'parity-synthetic-project-key';
const ids = {
  project_id: 'prj_01j5abcdefghjkmnpqrstvwxyz',
  workspace_id: 'wsp_01j5abcdefghjkmnpqrstvwxyz',
  chat_id: 'cht_01j5abcdefghjkmnpqrstvwxyz',
  turn_id: 'cmpl_01j5abcdefghjkmnpqrstvwxyz',
  task_id: 'cmpl_01j5abcdefghjkmnpqrstvwxy2',
  attachment_id: 'catt_01j5abcdefghjkmnpqrstvwxyz',
  agent_id: 'ag_01j5abcdefghjkmnpqrstvwxyz',
  team_id: 'team_01j5abcdefghjkmnpqrstvwxyz',
  skill_id: 'psk_01j5abcdefghjkmnpqrstvwxyz',
  cron_id: 'cron_01j5abcdefghjkmnpqrstvwxyz',
  file_id: 'file_01j5abcdefghjkmnpqrstvwxyz',
  operation_id: 'wop_01j5abcdefghjkmnpqrstvwxyz',
  completion_id: 'cmpl_01j5abcdefghjkmnpqrstvwxy3',
  record: 'igr_01j5abcdefghjkmnpqrstvwxyz',
  key_id: 'key_01j5abcdefghjkmnpqrstvwxyz',
  category_id: 'cat_01j5abcdefghjkmnpqrstvwxyz',
  provider: 'fal',
  name: 'a/b',
};
const queryValues = { path: '/', kind: 'original', after: 0, generation: 'igr_x', artifact: 'art_x', expires: 123, signature: 'abc', callback_token: 'callback-token' };
const bodies = {
  deliverWorkflowResult: { workspace_id: ids.workspace_id, event_id: 'evt-1', task_id: 'task-1', status: 'completed', output: 'done' },
  delegateToTeam: { workspace_id: ids.workspace_id, event_id: 'evt-1', origin_turn_id: ids.turn_id, target_chat_id: 'cht_01j5abcdefghjkmnpqrstvwxy0', prompt: 'Work' },
  classifyPhase: { request_id: 'req-1', task_context: 'goal', phase_id: 'review', attempt: 1, final_output: 'done' },
  classifyChoice: { request_id: 'req-1', context: 'full output', question: 'Next?', choices: [{ label: 'Continue', description: 'Ready' }, { label: 'Ask', description: 'Missing input' }] },
  startIndependentJob: { workspace_id: ids.workspace_id, request_id: 'job-1', prompt: 'Work' },
  cancelDetachedTask: { subtree: false },
  sendChatMessage: { message: 'hello' },
  updateChat: { title: 'Renamed' },
  createProjectSkill: { name: 'incident_response', content: '# Skill' },
  updateProjectSkill: { content: '# Skill' },
  updateChatCron: { prompt: 'daily check' },
  convertWorkspaceFileToPdf: { path: '/wiki/guide.md' },
  createImageGeneration: { prompt: 'A sample' },
  uploadChatAttachment: { file: new File(['input'], 'notes.pdf', { type: 'application/pdf' }) },
  uploadWikiSource: { file: new File(['input'], 'notes.md', { type: 'text/markdown' }) },
  uploadImage: { file: new File(['image'], 'image.png', { type: 'image/png' }) },
  testGenerateImage: { files: [new File(['image'], 'image.png', { type: 'image/png' })], prompt: 'diagnostic', model_code: 'model' },
};
const parameterOverrides = {
  getWikiCategoryIndex: { all: true },
  downloadArtifact: { generation: 'igr_x', artifact: 'art_x', expires: 123, signature: 'abc' },
};
const headerOverrides = {
  handleProviderWebhook: { 'webhook-id': 'wh_1', 'webhook-timestamp': '1700000000', 'webhook-signature': 'sig', 'X-BFL-Signature': 'sig' },
};
const capabilityDocument = JSON.parse(readFileSync(new URL('../testdata/parity/sdk-parity-accepted.json', import.meta.url), 'utf8')).capability_documents.production_v3;

function parametersFor(operation, id) {
  const params = { ...(parameterOverrides[id] ?? {}) };
  for (const parameter of operation.parameters) {
    if (!parameter.required || parameter.in === 'header') continue;
    if (parameter.in === 'path') params[parameter.name] = ids[parameter.name] ?? 'id';
    else if (parameter.in === 'query' && !(parameter.name in params)) params[parameter.name] = queryValues[parameter.name] ?? 'value';
  }
  if (operation.parameters.some(parameter => parameter.name === 'Idempotency-Key' && parameter.required)) params.idempotencyKey = `idem-${id}`;
  if (operation.bodyRequired) params.body = bodies[id] ?? { name: 'example' };
  return params;
}

function expectedPath(operation, params) {
  let path = operation.path;
  for (const parameter of operation.parameters) {
    if (parameter.in !== 'path') continue;
    path = path.replace(`{${parameter.name}}`, encodeURIComponent(String(params[parameter.name])));
  }
  return path;
}

async function startServer(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    requests.push({ method: req.method, path, query: url.searchParams, headers: req.headers, body: Buffer.concat(chunks) });
    const headers = {};
    if (req.headers['x-envai-contract-version']) headers['X-Envai-Contract-Version'] = req.headers['x-envai-contract-version'];
    if (path.startsWith('/atp/v3/') && req.headers['x-envai-extensions']) headers['X-Envai-Extensions'] = req.headers['x-envai-extensions'];
    if (path.endsWith('/capabilities')) {
      res.writeHead(200, { ...headers, 'content-type': 'application/json' });
      res.end(JSON.stringify(capabilityDocument));
      return;
    }
    const operation = Object.values(operations).find(candidate => candidate.path === path);
    const mode = operation?.mode ?? 'json';
    if (mode === 'empty') { res.writeHead(204, headers); res.end(); return; }
    if (mode === 'stream') { res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' }); res.end(); return; }
    if (mode === 'binary') { res.writeHead(200, { ...headers, 'content-type': 'application/octet-stream' }); res.end('bytes'); return; }
    res.writeHead(200, { ...headers, 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: { id: 'value' }, status: 'accepted', turn_id: ids.turn_id, task_id: ids.task_id, target_chat_id: ids.chat_id, turn_id_: ids.turn_id }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/api/v1` };
}

test('shared operation inventory identity', () => {
  assert.equal(createHash('sha256').update(inventoryBytes).digest('hex'), INVENTORY_SHA256);
  assert.equal(inventory.summary.total_operations, 93);
  assert.equal(inventory.summary.wire_operations, 90);
  assert.deepEqual(inventory.summary.no_wire_stubs, ['createApiKey', 'listApiKeys', 'deleteApiKey']);
  assert.deepEqual(inventory.summary.by_auth_class, { project_api_key: 84, public: 3, session_only_no_wire_stub: 3, local_environment_only: 1, signed_url: 1, provider_callback: 1 });
  assert.deepEqual(inventory.operations.map(entry => entry.id).sort(), Object.keys(operations).filter(id=>!['recoverProtectedContext','sendChatMessageWithModel'].includes(id)).sort());
});

for (const entry of inventory.operations) {
  test(`crosswalk ${entry.id}`, async t => {
    const operation = operations[entry.id];
    assert.ok(operation, `${entry.id}: no generated operation`);
    assert.equal(operation.method, entry.method, `${entry.id}: method`);
    assert.equal(operation.path, entry.path, `${entry.id}: path`);
    const stub = entry.auth.class === 'session_only_no_wire_stub';
    const publicClasses = ['public', 'signed_url', 'provider_callback', 'local_environment_only'];
    assert.equal(operation.public, publicClasses.includes(entry.auth.class), `${entry.id}: public flag disagrees with the auth class`);
    const { requests, baseUrl } = await startServer(t);
    const legacy = entry.id.endsWith('Legacy');
    const client = new EnvaiClient({ baseUrl, apiKey: API_KEY, ...(legacy ? { contractVersion: 2 } : { nativeTasks: true }), retry: { maxRetries: 0 } });
    assert.equal(typeof client[entry.id], 'function', `${entry.id}: no callable public method`);
    if (stub) {
      await assert.rejects(client[entry.id](parametersFor(operation, entry.id)), /human console session/, `${entry.id}: stub must refuse locally`);
      assert.equal(requests.length, 0, `${entry.id}: a session-only stub must never reach the wire`);
      return;
    }
    const params = parametersFor(operation, entry.id);
    const headers = headerOverrides[entry.id];
    // A response-shaped answer is not the subject here: the call is allowed to fail while
    // decoding the synthetic body, but it must never fail before the request reaches the wire.
    await client[entry.id](params, headers ? { headers } : {}).then(() => {}, () => {});
    const path = expectedPath(operation, params);
    const matching = requests.filter(request => request.path === path);
    assert.equal(matching.length, 1, `${entry.id}: expected exactly one request to ${path}, saw ${JSON.stringify(requests.map(request => `${request.method} ${request.path}`))}`);
    const request = matching[0];
    assert.equal(request.method, entry.method, `${entry.id}: wire method`);
    assert.equal(request.headers.authorization ?? null, entry.auth.class === 'project_api_key' ? `Bearer ${API_KEY}` : null, `${entry.id}: credential`);
    if (entry.id === 'handleProviderWebhook') {
      const signatureHeaders = Object.keys(request.headers).filter(name => /^(webhook-|x-fal-webhook-|x-bfl-)/.test(name));
      assert.equal(signatureHeaders.length, 4, `${entry.id}: the four supplied provider signature headers must reach the wire`);
    }
  });
}

test('provider callback signature surface matches the pinned contract', () => {
  const headers = operations.handleProviderWebhook.parameters.filter(parameter => parameter.in === 'header');
  assert.deepEqual(headers.map(parameter => parameter.name).sort(), ['X-BFL-Signature', 'X-Fal-Webhook-Request-Id', 'X-Fal-Webhook-Signature', 'X-Fal-Webhook-Timestamp', 'X-Fal-Webhook-User-Id', 'webhook-id', 'webhook-signature', 'webhook-timestamp']);
  assert.equal(headers.every(parameter => parameter.required === false), true);
});
