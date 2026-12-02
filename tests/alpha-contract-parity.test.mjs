import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvaiClient, FileError, ServerError, parseEvent } from '../dist/index.js';
import { capabilities, chatId, event, json, sse } from './helpers.mjs';

test('ATP decoding and live SSE preserve optional generated-image artifact metadata', async () => {
  const started = event('agent.started', 1);
  const legacy = { ...started, v: 3, seq: 2, type: 'agent.artifact', data: {
    artifact_id: 'image-1', name: 'image.png', media_type: 'image/png', size: 12,
  } };
  const generated = { ...legacy, seq: 3, data: { ...legacy.data,
    path: '/artifact/image.png', generation_id: 'generation-1', expires_at: '2026-12-01T18:00:00Z',
  } };
  assert.deepEqual(parseEvent(legacy).data, legacy.data);
  assert.deepEqual(parseEvent(generated).data, generated.data);

  const c = new EnvaiClient({ baseUrl: 'https://offline.test', fetch: async () => sse([started, legacy, generated, event('turn.completed', 4)]) });
  const result = [];
  for await (const item of c.events(chatId, { maxReconnects: 0 })) {
    if (item.type === 'agent.artifact') result.push(item.data);
    if (item.type === 'turn.completed') break;
  }
  assert.deepEqual(result, [legacy.data, generated.data]);
});

test('strict workspace file listing preserves typed Wiki metadata and file conflict', async () => {
  const workspaceId = 'wsp_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const descriptor = { path: '/wiki', name: 'wiki', type: 'directory', size: 0, modified_at: null, mime_type: null };
  const data = { ...descriptor, entries: [{ ...descriptor, type: 'file', path: '/wiki/sample', name: 'sample',
    wiki: { kind: 'source', id: 'source-1', revision: 1, status: 'raw' },
  }] };
  const c = new EnvaiClient({ baseUrl: 'https://offline.test', strictValidation: true, fetch: async url =>
    new URL(url).searchParams.get('path') === '/'
      ? json({ data })
      : json({ error: { type: 'file_conflict', code: 'file_conflict', message: 'Conflict' } }, 409),
  });
  assert.deepEqual(await c.indexWorkspaceFiles({ workspace_id: workspaceId, path: '/' }), data);
  await assert.rejects(c.indexWorkspaceFiles({ workspace_id: workspaceId, path: '/wiki' }), error =>
    error instanceof FileError && error.httpStatus === 409 && error.code === 'file_conflict');
});

test('provider configuration failures retain status, type and code without image resubmission', async () => {
  let requests = 0;
  const c = new EnvaiClient({ baseUrl: 'https://offline.test', fetch: async url => {
    if (url.endsWith('/capabilities')) return json(capabilities);
    requests++;
    return json({ error: { type: 'provider_configuration_error', code: 'provider_configuration_error', message: 'Unavailable' } }, 503);
  } });
  await assert.rejects(c.createImageGeneration({ body: { prompt: 'A sample' } }), error =>
    error instanceof ServerError && error.httpStatus === 503 && error.code === 'provider_configuration_error');
  assert.equal(requests, 1);
});
