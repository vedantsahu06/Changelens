import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createIncidentMemoryAction
} from '../src/rovo/services/incident-memory-action.service.js';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';

const CONTEXT = {
  principal: { accountId: 'test-account' },
  installation: { contexts: [{ cloudId: CLOUD_ID }] }
};


function authorization({ authorized = true } = {}) {

  const service = new RovoAuthorizationService({
    requestJira: async () => ({ ok: true, json: async () => ({}) })
  });

  service.authorizeIssue = async (issueKey, context) =>
    authorized
      ? {
          authorized: true,
          accountId: context.principal.accountId,
          issueKey,
          issueId: '10010'
        }
      : {
          authorized: false,
          code: 'ISSUE_NOT_ACCESSIBLE',
          message: 'The Jira issue is unavailable.'
        };

  return service;

}


function repository({ latest = true, ageMs = 60 * 1000 } = {}) {

  const state = {
    saved: [],
    stored: latest
      ? {
          snapshotId: TEST_SNAPSHOT_ID,
          createdAt: new Date(Date.now() - ageMs).toISOString(),
          snapshot: createSnapshot()
        }
      : null
  };

  return {
    state,
    async getLatest(accountId) {
      assert.equal(accountId, 'test-account');
      return state.stored;
    },
    async save(snapshot, accountId) {
      state.saved.push(accountId);
      const createdAt = new Date().toISOString();
      state.stored = { snapshotId: TEST_SNAPSHOT_ID, createdAt, snapshot };
      return { snapshotId: TEST_SNAPSHOT_ID, createdAt };
    }
  };

}


function discovery(overrides = {}) {

  const calls = [];

  return {
    calls,
    async discover(issueKey, cloudId) {
      calls.push([issueKey, cloudId]);
      const snapshot = createSnapshot();
      snapshot.validation = { status: 'valid', graphIntegrity: 'passed' };
      return { ...snapshot, ...overrides };
    }
  };

}


function createAction(options = {}) {

  return createIncidentMemoryAction({
    authorizationService: authorization(options),
    snapshotRepository: options.repository || repository(),
    contextDiscoveryService: options.discovery || discovery(),
    logger: { warn() {}, error() {}, log() {} }
  });

}


test('Returns a serialised M2 analysis from the persisted snapshot', async () => {

  const discoveryService = discovery();

  const action = createAction({ discovery: discoveryService });

  const result = await action(
    { issueKey: 'pay-10', context: { cloudId: CLOUD_ID } },
    CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.module, 'M2');

  assert.equal(result.issueKey, 'PAY-10');

  assert.equal(result.execution.contextMode, 'reused-recent-snapshot');

  assert.equal(discoveryService.calls.length, 0);

  assert.ok(result.incidentMemory.findings.length > 0);

  assert.equal(
    result.incidentMemory.preventionChecks[0].title,
    'Idempotency regression test'
  );

  assert.ok(result.incidentMemory.interpretationGuidance.length > 0);

});


test('Does not expose internal graph or snapshot identifiers', async () => {

  const result = await createAction()(
    { issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } },
    CONTEXT
  );

  const serialized = JSON.stringify(result);

  assert.ok(!serialized.includes(TEST_SNAPSHOT_ID));

  assert.ok(!serialized.includes('graphOverlay'));

  assert.ok(!serialized.includes('resolution:'));

});


test('Runs and persists M0 discovery when no snapshot exists', async () => {

  const repo = repository({ latest: false });

  const discoveryService = discovery();

  const result = await createAction({
    repository: repo,
    discovery: discoveryService
  })({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.execution.contextMode, 'fresh-discovery');

  assert.deepEqual(discoveryService.calls, [['PAY-10', CLOUD_ID]]);

  assert.deepEqual(repo.state.saved, ['test-account']);

});


test('Rediscovers context when the stored snapshot is stale', async () => {

  // A snapshot from yesterday could miss links, incidents or postmortems
  // added since, so it must not be reused for the assistant's answer.

  const repo = repository({ ageMs: 24 * 60 * 60 * 1000 });

  const discoveryService = discovery();

  const result = await createAction({
    repository: repo,
    discovery: discoveryService
  })({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.execution.contextMode, 'fresh-discovery');

  assert.equal(discoveryService.calls.length, 1);

  assert.deepEqual(repo.state.saved, ['test-account']);

});


test('Rejects invalid issue keys', async () => {

  const result = await createAction()({ issueKey: 'not a key' }, CONTEXT);

  assert.equal(result.error.code, 'INVALID_ISSUE_KEY');

});


test('Rejects unauthorised issues', async () => {

  const result = await createAction({ authorized: false })(
    { issueKey: 'PAY-10' },
    CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(result.error.code, 'ISSUE_NOT_ACCESSIBLE');

});


test('Rejects mismatched cloud context during fresh discovery', async () => {

  const result = await createAction({
    repository: repository({ latest: false })
  })(
    {
      issueKey: 'PAY-10',
      context: { cloudId: '11111111-1111-1111-1111-111111111111' }
    },
    CONTEXT
  );

  assert.equal(result.error.code, 'CLOUD_CONTEXT_MISMATCH');

});


test('Rejects mismatched cloud context before reusing a snapshot', async () => {

  const discoveryService = discovery();

  const result = await createAction({ discovery: discoveryService })(
    {
      issueKey: 'PAY-10',
      context: { cloudId: '11111111-1111-4111-8111-111111111111' }
    },
    CONTEXT
  );

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'CLOUD_CONTEXT_MISMATCH');
  assert.equal(discoveryService.calls.length, 0);

});


test('Rejects discovered context for a different issue', async () => {

  const discoveryService = discovery();

  discoveryService.discover = async () => {
    const snapshot = createSnapshot();
    snapshot.context.jira.issue.id = '99999';
    snapshot.validation = { status: 'valid', graphIntegrity: 'passed' };
    return snapshot;
  };

  const result = await createAction({
    repository: repository({ latest: false }),
    discovery: discoveryService
  })({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.error.code, 'CONTEXT_IDENTITY_MISMATCH');

});


test('Rejects discovered context that failed validation', async () => {

  const result = await createAction({
    repository: repository({ latest: false }),
    discovery: discovery({ validation: { status: 'invalid' } })
  })({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.error.code, 'CONTEXT_VALIDATION_FAILED');

});


test('Converts unexpected errors into a safe failure', async () => {

  const discoveryService = discovery();

  discoveryService.discover = async () => {
    throw new Error('internal secret detail');
  };

  const result = await createAction({
    repository: repository({ latest: false }),
    discovery: discoveryService
  })({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.error.code, 'INCIDENT_MEMORY_FAILED');

  assert.ok(!JSON.stringify(result).includes('secret'));

});
