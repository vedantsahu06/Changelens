import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createIncidentMemoryRequestHandler
} from '../src/modules/incident-memory/index.js';

import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const silentLogger = {
  warn() {},
  error() {}
};


function createRepository({
  latest = { snapshotId: TEST_SNAPSHOT_ID, snapshot: createSnapshot() },
  byId = null,
  error = null
} = {}) {

  const calls = [];

  return {

    calls,

    async getLatest(accountId, issueKey) {

      calls.push(['getLatest', accountId, issueKey]);

      if (error) throw error;

      return latest;

    },

    async get(accountId, issueKey, snapshotId) {

      calls.push(['get', accountId, issueKey, snapshotId]);

      if (error) throw error;

      return byId;

    }

  };

}


function createRequest(overrides = {}) {

  return {
    payload: {},
    context: {
      accountId: 'account-1',
      extension: { issue: { key: 'PAY-10' } }
    },
    ...overrides
  };

}


test('Analyses the latest snapshot for the authenticated user and issue', async () => {

  const repository = createRepository();

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: repository,
    logger: silentLogger
  });

  const response = await handler(createRequest());

  assert.equal(response.success, true);

  assert.equal(response.result.snapshotId, TEST_SNAPSHOT_ID);

  assert.equal(validateModuleResult(response.result).valid, true);

  assert.deepEqual(repository.calls[0], ['getLatest', 'account-1', 'PAY-10']);

});


test('Loads a specific snapshot only within the caller scope', async () => {

  const repository = createRepository({
    byId: { snapshotId: TEST_SNAPSHOT_ID, snapshot: createSnapshot() }
  });

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: repository,
    logger: silentLogger
  });

  const response = await handler(createRequest({
    payload: {
      snapshotId: TEST_SNAPSHOT_ID,
      // Client-supplied identity must be ignored.
      accountId: 'attacker',
      issueKey: 'OTHER-1'
    }
  }));

  assert.equal(response.success, true);

  assert.deepEqual(
    repository.calls[0],
    ['get', 'account-1', 'PAY-10', TEST_SNAPSHOT_ID]
  );

});


test('Rejects requests without issue context', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: createRepository(),
    logger: silentLogger
  });

  const response = await handler(createRequest({
    context: { accountId: 'account-1' }
  }));

  assert.equal(response.success, false);

  assert.equal(response.error.code, 'ISSUE_CONTEXT_UNAVAILABLE');

});


test('Rejects unauthenticated requests', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: createRepository(),
    logger: silentLogger
  });

  const response = await handler(createRequest({
    context: { extension: { issue: { key: 'PAY-10' } } }
  }));

  assert.equal(response.error.code, 'AUTHENTICATION_REQUIRED');

});


test('Rejects malformed snapshot identifiers before storage access', async () => {

  const repository = createRepository();

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: repository,
    logger: silentLogger
  });

  const response = await handler(createRequest({
    payload: { snapshotId: 'bad id with spaces' }
  }));

  assert.equal(response.error.code, 'INVALID_SNAPSHOT_ID');

  assert.equal(repository.calls.length, 0);

});


test('Reports a missing snapshot without running analysis', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: createRepository({ latest: null }),
    logger: silentLogger
  });

  const response = await handler(createRequest());

  assert.equal(response.error.code, 'SNAPSHOT_UNAVAILABLE');

});


test('Hides storage errors such as integrity or scope failures', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: createRepository({
      error: new Error('Snapshot integrity verification failed: secret detail')
    }),
    logger: silentLogger
  });

  const response = await handler(createRequest());

  assert.equal(response.error.code, 'SNAPSHOT_INVALID');

  assert.ok(!response.error.message.includes('secret'));

});


test('Converts unexpected analysis failures into a safe error', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: createRepository(),
    analyze: () => {
      throw new Error('internal stack detail');
    },
    logger: silentLogger
  });

  const response = await handler(createRequest());

  assert.equal(response.error.code, 'ANALYSIS_FAILED');

  assert.ok(!response.error.message.includes('internal'));

});


test('Requires a snapshot repository', () => {

  assert.throws(() => createIncidentMemoryRequestHandler({}));

});
