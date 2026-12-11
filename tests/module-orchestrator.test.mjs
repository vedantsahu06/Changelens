import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createModuleOrchestrator,
  resolveExecutionOrder
} from '../src/orchestration/module-orchestrator.js';

import {
  createModuleRunners
} from '../src/orchestration/module-runners.js';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const silent = { error() {} };


test('Derives execution order from the module registry', () => {

  assert.deepEqual(
    resolveExecutionOrder(['M3']),
    ['M0', 'M1', 'M2', 'M3']
  );

});


test('Rejects circular module dependencies', () => {

  assert.throws(
    () => resolveExecutionOrder(['A'], {
      A: { dependencies: ['B'] },
      B: { dependencies: ['A'] }
    }),
    /Circular/
  );

});


test('Runs M2 through the orchestrator with the shared contract', async () => {

  const orchestrator = createModuleOrchestrator({
    runners: createModuleRunners(),
    logger: silent
  });

  const run = await orchestrator.run({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID,
    modules: ['M2']
  });

  assert.deepEqual(run.executionOrder, ['M0', 'M2']);

  assert.equal(run.statuses.M2, 'completed');

  for (const result of Object.values(run.results)) {
    assert.equal(validateModuleResult(result).valid, true);
    assert.equal(result.snapshotId, TEST_SNAPSHOT_ID);
  }

});


test('Marks modules without runners as not implemented and blocks dependants', async () => {

  const run = await createModuleOrchestrator({
    runners: createModuleRunners(),
    logger: silent
  }).run({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID
  });

  assert.equal(run.statuses.M1, 'not_implemented');

  assert.equal(run.statuses.M2, 'completed');

  // M3 depends on M1, which has no result, so it must not run.

  assert.equal(run.statuses.M3, 'not_executed');

  assert.ok(run.results.M3.limitations[0].includes('M1'));

  assert.equal(run.statuses.M5, 'not_executed');

});


test('Passes dependency results to downstream runners', async () => {

  let received = null;

  const run = await createModuleOrchestrator({
    runners: {
      ...createModuleRunners(),
      M1: ({ snapshotId }) =>
        createModuleResult({ module: 'M1', snapshotId, status: 'completed' }),
      M3: ({ snapshotId, dependencies }) => {
        received = dependencies;
        return createModuleResult({ module: 'M3', snapshotId, status: 'partial' });
      }
    },
    logger: silent
  }).run({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID,
    modules: ['M3']
  });

  assert.equal(run.statuses.M3, 'partial');

  assert.deepEqual(Object.keys(received).sort(), ['M0', 'M1', 'M2']);

  assert.equal(received.M2.module, 'M2');

});


test('Rejects runner results with the wrong identity', async () => {

  const run = await createModuleOrchestrator({
    runners: {
      M2: () => createModuleResult({
        module: 'M2',
        snapshotId: 'another-snapshot',
        status: 'completed'
      })
    },
    logger: silent
  }).run({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID,
    modules: ['M2']
  });

  assert.equal(run.statuses.M2, 'failed');

});


test('Contains runner exceptions as failed results', async () => {

  const run = await createModuleOrchestrator({
    runners: { M2: () => { throw new Error('boom'); } },
    logger: silent
  }).run({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID,
    modules: ['M2']
  });

  assert.equal(run.statuses.M2, 'failed');

  assert.ok(!JSON.stringify(run).includes('boom'));

});


test('An invalid snapshot blocks every analytical module', async () => {

  const snapshot = createSnapshot({ validation: { status: 'invalid' } });

  const run = await createModuleOrchestrator({
    runners: createModuleRunners(),
    logger: silent
  }).run({ snapshot, snapshotId: TEST_SNAPSHOT_ID, modules: ['M2'] });

  assert.equal(run.statuses.M0, 'failed');

  assert.equal(run.statuses.M2, 'not_executed');

});


test('Requires a snapshot identity', async () => {

  await assert.rejects(() =>
    createModuleOrchestrator().run({ snapshot: createSnapshot(), snapshotId: '' })
  );

});
