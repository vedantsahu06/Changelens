import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createBlastRadiusAction
} from '../src/rovo/services/blast-radius-action.service.js';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';

import {
  buildFixtureSnapshot
} from './fixtures/blast-radius.fixture.mjs';


const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';

const CONTEXT = {
  principal: { accountId: 'test-account' },
  installation: { contexts: [{ cloudId: CLOUD_ID }] }
};

const PAYLOAD = { issueKey: 'cl-1', context: { cloudId: CLOUD_ID } };


function snapshot() {
  const value = buildFixtureSnapshot();
  value.validation = { status: 'valid', graphIntegrity: 'passed' };
  return value;
}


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
          issueId: 'id-CL-1'
        }
      : {
          authorized: false,
          code: 'ISSUE_ACCESS_UNAVAILABLE',
          message: 'The requested issue is unavailable or inaccessible.'
        };

  return service;

}


function repository({ ageMs = null } = {}) {

  const state = {
    saved: [],
    stored: ageMs === null
      ? null
      : {
          snapshotId: 'stored-1',
          createdAt: new Date(Date.now() - ageMs).toISOString(),
          snapshot: snapshot()
        }
  };

  return {
    state,
    async getLatest() {
      return state.stored;
    },
    async save(value, accountId) {
      state.saved.push(accountId);
      return { snapshotId: 'saved-1', createdAt: new Date().toISOString() };
    }
  };

}


function discovery(mutate = value => value) {

  const calls = [];

  return {
    calls,
    async discover(issueKey, cloudId) {
      calls.push([issueKey, cloudId]);
      return mutate(snapshot());
    }
  };

}


function createAction(options = {}) {

  return createBlastRadiusAction({
    authorizationService: authorization(options),
    snapshotRepository: options.repository ?? repository(),
    contextDiscoveryService: options.discovery || discovery(),
    logger: { warn() {}, error() {}, log() {} }
  });

}


test('Returns a plain-language Blast Radius for a fresh discovery', async () => {

  const repo = repository();

  const discoveryService = discovery();

  const result = await createAction({
    repository: repo,
    discovery: discoveryService
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, true);
  assert.equal(result.module, 'M1');
  assert.equal(result.issueKey, 'CL-1');
  assert.equal(result.execution.contextMode, 'fresh-discovery');
  assert.deepEqual(discoveryService.calls, [['CL-1', CLOUD_ID]]);
  assert.deepEqual(repo.state.saved, ['test-account']);

  const blastRadius = result.blastRadius;

  assert.deepEqual(
    blastRadius.workThatMustFinishFirst.map(item => item.key).sort(),
    ['CL-2', 'CL-5', 'CL-7']
  );

  assert.deepEqual(
    blastRadius.workWaitingOnThisChange.map(item => item.key).sort(),
    ['CL-6', 'CL-8']
  );

  // "Relates to" links are explained, never turned into dependencies.
  assert.ok(
    !blastRadius.workThatMustFinishFirst.some(item => item.key === 'CL-3')
  );
  assert.match(blastRadius.interpretation[0], /Relates to/);

});


test('Does not send internal labels or identifiers to Rovo', async () => {

  const result = await createAction()(PAYLOAD, CONTEXT);

  const serialized = JSON.stringify(result);

  for (const raw of [
    'direct-blocker',
    'transitive-dependent',
    'm1-deterministic',
    'graphOverlay',
    'issue:CL-',
    'ari:cloud',
    'snapshot-001',
    'saved-1'
  ]) {
    assert.ok(!serialized.includes(raw), `leaked ${raw}`);
  }

});


test('Reuses a recent snapshot instead of rediscovering', async () => {

  const discoveryService = discovery();

  const result = await createAction({
    repository: repository({ ageMs: 60 * 1000 }),
    discovery: discoveryService
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, true);
  assert.equal(result.execution.contextMode, 'reused-recent-snapshot');
  assert.equal(discoveryService.calls.length, 0);

});


test('Rediscovers when the stored snapshot is stale', async () => {

  const discoveryService = discovery();

  const result = await createAction({
    repository: repository({ ageMs: 2 * 60 * 60 * 1000 }),
    discovery: discoveryService
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, true);
  assert.equal(result.execution.contextMode, 'fresh-discovery');
  assert.equal(discoveryService.calls.length, 1);

});


test('Still analyses when the snapshot cannot be persisted', async () => {

  const repo = repository();

  repo.save = async () => {
    throw new Error('storage unavailable');
  };

  const result = await createAction({ repository: repo })(PAYLOAD, CONTEXT);

  assert.equal(result.success, true);

});


test('Rejects unauthorised issues before discovery', async () => {

  const discoveryService = discovery();

  const result = await createAction({
    authorized: false,
    discovery: discoveryService
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'ISSUE_ACCESS_UNAVAILABLE');
  assert.equal(discoveryService.calls.length, 0);

});


test('Rejects invalid issue keys', async () => {

  const result = await createAction()({ issueKey: 'not a key' }, CONTEXT);

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'INVALID_ISSUE_KEY');

});


test('Rejects discovered context for a different issue', async () => {

  const result = await createAction({
    discovery: discovery(value => {
      value.context.jira.issue.id = 'id-OTHER';
      return value;
    })
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'CONTEXT_IDENTITY_MISMATCH');

});


test('Rejects mismatched cloud context', async () => {

  const result = await createAction()(PAYLOAD, {
    ...CONTEXT,
    installation: {
      contexts: [{ cloudId: '11111111-1111-4111-8111-111111111111' }]
    }
  });

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'CLOUD_CONTEXT_MISMATCH');

});


test('Converts unexpected errors into a safe failure', async () => {

  const result = await createAction({
    discovery: {
      async discover() {
        throw new Error('internal detail');
      }
    }
  })(PAYLOAD, CONTEXT);

  assert.equal(result.success, false);
  assert.equal(result.error.code, 'BLAST_RADIUS_FAILED');
  assert.ok(!JSON.stringify(result).includes('internal detail'));

});
