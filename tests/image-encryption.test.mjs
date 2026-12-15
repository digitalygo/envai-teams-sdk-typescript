import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvaiClient, NotFoundError, operations } from '../dist/index.js';
import { json } from './helpers.mjs';

const record = 'igr_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const status = {
  id: record,
  status: 'queued',
  provider: 'provider',
  initial_provider: 'provider',
  routed: false,
  model: 'image-model',
  created_at: '2026-12-15T17:00:00Z',
  submitted_at: null,
  completed_at: null,
  expires_at: '2026-12-15T19:00:00Z',
};

test('image status opt-in sends exactly require_encryption=1 and preserves ordinary reads', async () => {
  const calls = [];
  const client = new EnvaiClient({
    baseUrl: 'https://example.test/api/v1',
    apiKey: 'fixture-key',
    fetch: async (url, init) => {
      calls.push({ url: new URL(url), method: init.method });
      return json({ data: status });
    },
  });
  assert.deepEqual(await client.images.get({ record }), status);
  assert.deepEqual(await client.getImageGeneration({ record, require_encryption: '1' }), status);
  assert.deepEqual(calls.map(({ url, method }) => [method, url.pathname, url.search]), [
    ['GET', '/api/v1/images/generations/' + record, ''],
    ['GET', '/api/v1/images/generations/' + record, '?require_encryption=1'],
  ]);
});

test('image status 404 in strict encryption mode maps to NotFoundError without an unencrypted retry', async () => {
  const queries = [];
  const client = new EnvaiClient({
    baseUrl: 'https://example.test/api/v1',
    apiKey: 'fixture-key',
    fetch: async (url) => {
      queries.push(new URL(url).search);
      return json({ error: { type: 'not_found', code: 'not_found', message: 'Not found' } }, 404);
    },
  });
  await assert.rejects(client.images.get({ record, require_encryption: '1' }), error =>
    error instanceof NotFoundError && error.httpStatus === 404);
  assert.deepEqual(queries, ['?require_encryption=1']);
  assert.equal(operations.listImageGenerations, undefined);
  assert.equal(operations.getImageGenerationHistory, undefined);
});
