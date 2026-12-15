import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

// The waiter model distribution contract: the repository copy must stay byte-identical to the
// shared accepted evidence copy and the checker must be run from this repository copy.
const expected = {
  'waiter_model_check_v3.py': '8133d72c7fd3620dca6a010eee52a514a2fbefad4ee10a9d61067d596a410b58',
  'waiter-model.v3.json': '20def64d01fa96113695c3ea83fbbb6eb1b7ac7a4d2e31db09bb525f59c93c1a',
  'checker-report.v3.json': 'c13c710a58efd64b2a281b1c27c70abf5f25429193341c166461b1eb4c4cccb0',
  'waiter_model_check.py': '070d03165011b0fe1ac24d36890910c62613505639a8af66bc4ad91f5c7ffb5d',
  'waiter-model.v2.json': '3ef96e4391ac8c27d528ad4c611a141032a6e0d917c97c24512a358fb1be8168',
  'checker-report.v2.json': '1f727e470040dec8e81a400f3f346e37ab450d4b7856e11c5013c79bad1247ab',
};
const digest = name => createHash('sha256').update(readFileSync(new URL('../tools/waiter-model/' + name, import.meta.url))).digest('hex');

test('waiter model distribution digests', () => {
  for (const [name, sha256] of Object.entries(expected)) assert.equal(digest(name), sha256, name);
  const model = JSON.parse(readFileSync(new URL('../tools/waiter-model/waiter-model.v2.json', import.meta.url), 'utf8'));
  assert.equal(model.model_id, 'envai-teams-waiter-lifecycle');
  assert.equal(model.model_version, '1.2.0');
  assert.equal(model.server_pin, '942e61b745914617d2c146ace2a4b311850729f7');
  assert.equal(model.distribution.targets.typescript, 'tools/waiter-model/');
  const report = JSON.parse(readFileSync(new URL('../tools/waiter-model/checker-report.v2.json', import.meta.url), 'utf8'));
  assert.equal(report.model_sha256, expected['waiter-model.v2.json']);
  assert.equal(report.model_version, '1.2.0');
});

test('repository waiter model 1.3.0 covers dispatch, delivery and local stops', () => {
  const model = JSON.parse(readFileSync(new URL('../tools/waiter-model/waiter-model.v3.json', import.meta.url), 'utf8'));
  const report = JSON.parse(readFileSync(new URL('../tools/waiter-model/checker-report.v3.json', import.meta.url), 'utf8'));
  assert.equal(model.model_id, 'envai-teams-waiter-lifecycle');
  assert.equal(model.model_version, '1.3.0');
  assert.equal(model.server_pin, '942e61b745914617d2c146ace2a4b311850729f7');
  assert.equal(model.distribution.targets.typescript, 'tools/waiter-model/');
  assert.equal(report.model_sha256, expected['waiter-model.v3.json']);
  assert.equal(report.checker_sha256, expected['waiter_model_check_v3.py']);
  assert.equal(report.model_version, model.model_version);
  assert.equal(report.ok, true);
  assert.equal(Object.keys(report.canonical.witnesses).length, 24);
  const output = execFileSync('python3', ['tools/waiter-model/waiter_model_check_v3.py', '--model', 'tools/waiter-model/waiter-model.v3.json', '--check', '--negative'], { encoding: 'utf8' });
  assert.match(output, /canonical: 992 states, 1048 edges, depth 10 violations: \[\] missing witnesses: \[\]/);
  assert.equal(output.match(/exact: True/g)?.length, 18);
  assert.match(output, /result: OK/);
});

test('archived waiter model 1.2.0 checker passes', () => {
  const output = execFileSync('python3', ['tools/waiter-model/waiter_model_check.py', '--model', 'tools/waiter-model/waiter-model.v2.json', '--check', '--negative'], { encoding: 'utf8' });
  assert.match(output, /result\s+: OK/);
  assert.match(output, /mutants caught : 11\/11/);
  assert.match(output, /canonical\s+: all invariants hold/);
});
