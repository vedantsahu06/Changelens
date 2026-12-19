/**
 * M4 — Remediation Intelligence: request handler, Rovo action and
 * serializer, manifest/prompt registration and panel selectors.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createRemediationRequestHandler
} from '../src/modules/remediation/services/remediation-request.service.js';

import {
  createIncidentMemoryRequestHandler
} from '../src/modules/incident-memory/index.js';

import {
  createRemediationAction
} from '../src/rovo/services/remediation-action.service.js';

import {
  serializeRemediationForRovo
} from '../src/rovo/services/remediation-serializer.service.js';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';

import {
  runAnalysis
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  selectRemediationOverview,
  selectPlanPhases,
  selectMitigationOverlay,
  describeRemediation,
  priorityLabelFor
} from '../static/hello-world/src/utils/remediationSelectors.js';

import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';

import {
  evaluatePolicies,
  normalizePolicy,
  generateObligations,
  buildGovernanceResult
} from '../src/modules/governance/index.js';

import { governanceSnapshot, governanceM1, governanceM2 } from './fixtures/governance-inputs.mjs';


const QUIET = { warn() {}, error() {}, log() {} };

const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';

const CONTEXT = {
  principal: { accountId: 'test-account' },
  installation: { contexts: [{ cloudId: CLOUD_ID }] }
};


function repository({ stored = true, ageMs = 60 * 1000, fail = false } = {}) {

  const state = {
    calls: [],
    saved: [],
    stored: stored
      ? {
          snapshotId: TEST_SNAPSHOT_ID,
          createdAt: new Date(Date.now() - ageMs).toISOString(),
          snapshot: createSnapshot()
        }
      : null
  };

  return {
    state,
    async getLatest(accountId, issueKey) {
      state.calls.push(['getLatest', accountId, issueKey]);
      if (fail) throw new Error('integrity');
      return state.stored;
    },
    async get(accountId, issueKey, snapshotId) {
      state.calls.push(['get', accountId, issueKey, snapshotId]);
      if (fail) throw new Error('integrity');
      return state.stored?.snapshotId === snapshotId ? state.stored : null;
    },
    async save(snapshot, accountId) {
      state.saved.push(accountId);
      const createdAt = new Date().toISOString();
      state.stored = { snapshotId: TEST_SNAPSHOT_ID, createdAt, snapshot };
      return { snapshotId: TEST_SNAPSHOT_ID, createdAt };
    }
  };

}


function request(overrides = {}) {

  return {
    payload: {},
    context: {
      accountId: 'test-account',
      extension: { issue: { key: 'PAY-10' } }
    },
    ...overrides
  };

}


// ---------------------------------------------------------------------
// Request handler (panel resolver)
// ---------------------------------------------------------------------

test('The request handler plans remediation from the stored snapshot', async () => {

  const repo = repository();

  const handler = createRemediationRequestHandler({ snapshotRepository: repo, logger: QUIET });

  const response = await handler(request());

  assert.equal(response.success, true);

  assert.equal(response.module, 'M4');

  assert.equal(response.result.module, 'M4');

  assert.equal(response.result.snapshotId, TEST_SNAPSHOT_ID);

  // No stored governance state: the stateless M3 evaluation is used.
  assert.ok(['completed', 'partial'].includes(response.upstream.M3));

  assert.ok(['completed', 'partial'].includes(response.upstream.M1));

  // Identity comes from the invocation context.
  assert.ok(repo.state.calls.every(call => call[1] === 'test-account' && call[2] === 'PAY-10'));

  // The stored snapshot is not mutated with the persistence record.
  assert.equal(repo.state.stored.snapshot.persistence, undefined);

});


// Stored (stateful) M3 governance supplied to M4.

function storedGovernance(snapshotId, { verified = false } = {}) {

  const evaluation = evaluatePolicies({
    snapshot: governanceSnapshot(),
    m1: governanceM1(),
    m2: governanceM2(),
    policy: normalizePolicy(null).policy,
    now: '2026-06-01T00:00:00.000Z'
  });

  const obligations = generateObligations(
    evaluation.requirements.filter(item => item.ruleKey === 'MISSING_VALIDATION_EVIDENCE'),
    { now: '2026-06-01T00:00:00.000Z' }
  ).map(obligation => (verified ? { ...obligation, status: 'VERIFIED' } : obligation));

  return buildGovernanceResult({ snapshotId, obligations, metadata: { stateful: true } });

}

test('M4 uses the stored governance state when it is available', async () => {

  const provided = [];

  const handler = createRemediationRequestHandler({
    snapshotRepository: repository(),
    logger: QUIET,
    governanceProvider: async (req, snapshotId) => {
      provided.push([req.context.accountId, snapshotId]);
      return storedGovernance(snapshotId);
    }
  });

  const response = await handler(request());

  assert.equal(response.success, true);
  assert.deepEqual(provided, [['test-account', TEST_SNAPSHOT_ID]]);
  assert.equal(response.result.data.inputs.M3.used, true);

  const governanceRisks = response.result.data.risks.filter(risk => risk.source === 'M3');

  assert.equal(governanceRisks.length, 1);
  assert.match(governanceRisks[0].sourceFindingId, /^m3:missing-validation-evidence:/);

});

test('M4 does not plan work for verified governance obligations', async () => {

  const handler = createRemediationRequestHandler({
    snapshotRepository: repository(),
    logger: QUIET,
    governanceProvider: async (req, snapshotId) => storedGovernance(snapshotId, { verified: true })
  });

  const response = await handler(request());

  assert.equal(response.success, true);
  assert.equal(response.result.data.risks.filter(risk => risk.source === 'M3').length, 0);

});

test('A failing governance provider falls back to the stateless evaluation', async () => {

  const handler = createRemediationRequestHandler({
    snapshotRepository: repository(),
    logger: QUIET,
    governanceProvider: async () => { throw new Error('storage down'); }
  });

  const response = await handler(request());

  assert.equal(response.success, true);
  assert.ok(['completed', 'partial'].includes(response.upstream.M3));

});


test('The request handler supplies M2 with its postmortem search to M4', async () => {

  const repo = repository();

  const searched = [];

  const handler = createRemediationRequestHandler({
    snapshotRepository: repo,
    postmortemSearchAdapter: {
      async search(keys) {
        searched.push(keys);
        return { status: 'collected', documents: [], searchedKeys: keys };
      }
    },
    logger: QUIET
  });

  const response = await handler(request());

  assert.equal(response.success, true);

  assert.equal(searched.length, 1);

  assert.ok(response.result.data.inputs.M2.used);

});


test('The request handler rejects missing context and invalid snapshot IDs', async () => {

  const handler = createRemediationRequestHandler({ snapshotRepository: repository(), logger: QUIET });

  assert.equal(
    (await handler({ context: { accountId: 'a', extension: { issue: { key: 'bad key' } } } })).error.code,
    'ISSUE_CONTEXT_UNAVAILABLE'
  );

  assert.equal(
    (await handler({ context: { extension: { issue: { key: 'PAY-10' } } } })).error.code,
    'AUTHENTICATION_REQUIRED'
  );

  assert.equal(
    (await handler(request({ payload: { snapshotId: '../../etc' } }))).error.code,
    'INVALID_SNAPSHOT_ID'
  );

});


test('The request handler reports a missing or unverifiable snapshot', async () => {

  const none = createRemediationRequestHandler({ snapshotRepository: repository({ stored: false }), logger: QUIET });

  assert.equal((await none(request())).error.code, 'SNAPSHOT_UNAVAILABLE');

  const broken = createRemediationRequestHandler({ snapshotRepository: repository({ fail: true }), logger: QUIET });

  assert.equal((await broken(request())).error.code, 'SNAPSHOT_INVALID');

});


test('The request handler explains when incident history is unavailable', async () => {

  const handler = createRemediationRequestHandler({
    snapshotRepository: repository(),
    incidentMemoryHandler: async () => ({
      success: false,
      error: { code: 'ANALYSIS_FAILED', message: 'Incident Memory analysis failed.' }
    }),
    logger: QUIET
  });

  const response = await handler(request());

  assert.equal(response.success, false);

  assert.equal(response.error.code, 'INCIDENT_MEMORY_UNAVAILABLE');

  assert.match(response.error.message, /incident history/);

});


test('The request handler hides unexpected errors', async () => {

  const handler = createRemediationRequestHandler({
    snapshotRepository: repository(),
    analyze: () => { throw new Error('secret internal detail'); },
    logger: QUIET
  });

  const response = await handler(request());

  assert.equal(response.error.code, 'ANALYSIS_FAILED');

  assert.doesNotMatch(JSON.stringify(response), /secret internal detail/);

});


test('The request handler passes the requested snapshot to M2 and M4', async () => {

  const repo = repository();

  const seen = [];

  const incidentMemoryHandler = createIncidentMemoryRequestHandler({ snapshotRepository: repo, logger: QUIET });

  const handler = createRemediationRequestHandler({
    snapshotRepository: repo,
    incidentMemoryHandler: async m2Request => {
      seen.push(m2Request.payload.snapshotId);
      return incidentMemoryHandler(m2Request);
    },
    logger: QUIET
  });

  const response = await handler(request({ payload: { snapshotId: TEST_SNAPSHOT_ID } }));

  assert.equal(response.success, true);

  assert.deepEqual(seen, [TEST_SNAPSHOT_ID]);

  assert.ok(repo.state.calls.some(call => call[0] === 'get' && call[3] === TEST_SNAPSHOT_ID));

});


// ---------------------------------------------------------------------
// Rovo action
// ---------------------------------------------------------------------

function authorization({ authorized = true } = {}) {

  const service = new RovoAuthorizationService({
    requestJira: async () => ({ ok: true, json: async () => ({}) })
  });

  service.authorizeIssue = async (issueKey, context) =>
    authorized
      ? { authorized: true, accountId: context.principal.accountId, issueKey, issueId: '10010' }
      : { authorized: false, code: 'ISSUE_NOT_ACCESSIBLE', message: 'The Jira issue is unavailable.' };

  return service;

}


function discovery() {

  const calls = [];

  return {
    calls,
    async discover(issueKey, cloudId) {
      calls.push([issueKey, cloudId]);
      const snapshot = createSnapshot();
      snapshot.validation = { status: 'valid', graphIntegrity: 'passed' };
      return snapshot;
    }
  };

}


function createAction(options = {}) {

  return createRemediationAction({
    authorizationService: authorization(options),
    snapshotRepository: options.repository || repository(),
    contextDiscoveryService: options.discovery || discovery(),
    requestHandler: options.requestHandler || null,
    logger: QUIET
  });

}


test('The Rovo action returns a serialised plan from a fresh snapshot', async () => {

  const discoveryService = discovery();

  const action = createAction({ discovery: discoveryService });

  const result = await action(
    { issueKey: 'pay-10', context: { cloudId: CLOUD_ID } },
    CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.module, 'M4');

  assert.equal(result.issueKey, 'PAY-10');

  assert.equal(result.execution.contextMode, 'reused-recent-snapshot');

  assert.equal(discoveryService.calls.length, 0);

  assert.equal(result.remediation.name, 'Remediation Intelligence');

  assert.ok(result.remediation.actions.length > 0);

  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 128 * 1024);

});


test('The Rovo action discovers and persists context when none is fresh', async () => {

  const repo = repository({ ageMs: 60 * 60 * 1000 });

  const discoveryService = discovery();

  const action = createAction({ repository: repo, discovery: discoveryService });

  const result = await action({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.execution.contextMode, 'fresh-discovery');

  assert.equal(discoveryService.calls.length, 1);

  assert.deepEqual(repo.state.saved, ['test-account']);

});


test('The Rovo action rejects invalid keys and unauthorised issues', async () => {

  assert.equal((await createAction()({ issueKey: 'not a key' }, CONTEXT)).error.code, 'INVALID_ISSUE_KEY');

  assert.equal(
    (await createAction({ authorized: false })({ issueKey: 'PAY-10' }, CONTEXT)).error.code,
    'ISSUE_NOT_ACCESSIBLE'
  );

});


test('The Rovo action passes on handler failures and hides unexpected errors', async () => {

  const failing = createAction({
    requestHandler: async () => ({ success: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: 'No snapshot.' } })
  });

  assert.equal(
    (await failing({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT)).error.code,
    'SNAPSHOT_UNAVAILABLE'
  );

  const throwing = createAction({
    requestHandler: async () => { throw new Error('internal stack'); }
  });

  const result = await throwing({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.error.code, 'REMEDIATION_FAILED');

  assert.doesNotMatch(JSON.stringify(result), /internal stack/);

});


// ---------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------

function m4Result() {

  const snapshot = {
    ...createSnapshot(),
    persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID }
  };

  return runAnalysis(snapshot, { modules: ['M4'] }).modules.M4;

}


test('The serializer uses plain wording and no internal identifiers or codes', () => {

  const serialized = serializeRemediationForRovo(m4Result());

  const text = JSON.stringify(serialized);

  for (const raw of [
    'M4:action', 'M4:risk', 'M4:plan', 'M2:evidence', 'issue:PAY',
    '"P1"', '"P2"', '"P3"', 'in-progress', 'unaddressed', '"proposed"',
    'GOVERNANCE_UNAVAILABLE', 'proven-fix', 'new-safeguards', 'not_implemented',
    'none-detected', 'usable-with-care', 'fix-reuse'
  ]) {
    assert.ok(!text.includes(raw), `${raw} leaked`);
  }

  assert.equal(serialized.actions[0].priority, 'Must do before release');

  assert.equal(serialized.recommendedApproach.name, 'Reuse the proven fix from PAY-11');

  assert.equal(serialized.recommendedApproach.useAlongside, 'Contain the impact during rollout');

  assert.match(serialized.plan.state, /Draft/);

  assert.ok(serialized.strategyComparison.length === 4);

  assert.ok(serialized.approachesToAvoid.some(item => item.key === 'OPS-1'));

  assert.ok(serialized.interpretationGuidance.some(line => /not an approved one/.test(line)));

});


test('The serializer bounds list sizes', () => {

  const serialized = serializeRemediationForRovo(m4Result());

  assert.ok(serialized.actions.length <= 15);

  assert.ok(serialized.risks.length <= 20);

  assert.ok(serialized.previousFixes.length <= 5);

  for (const item of serialized.actions) {
    assert.ok(item.steps.length <= 4);
  }

});


// ---------------------------------------------------------------------
// Manifest and prompt
// ---------------------------------------------------------------------

test('The manifest registers the M4 Rovo action within Forge limits', () => {

  // Normalise line endings: Windows checkouts use CRLF.
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  assert.match(manifest, /- key: rovo-remedy-handler\n\s+handler: index\.analyzeRemediationForRovo/);

  assert.match(manifest, /actions:\n(\s+- [a-z-]+\n)*\s+- analyze-remediation/);

  const block = manifest.split('- key: analyze-remediation')[1].split('\n    - key:')[0].split('\nresources:')[0];

  assert.match(block, /function: rovo-remedy-handler/);

  const description = block
    .split('description: >')[1]
    .split('inputs:')[0]
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ');

  assert.ok(description.length <= 255, `description is ${description.length} characters`);

  // Function keys are kept as short as the existing ones.
  for (const match of manifest.matchAll(/- key: (rovo-[a-z-]+)\n\s+handler:/g)) {
    assert.ok(match[1].length <= 20, match[1]);
  }

});


test('The Rovo prompt describes M4 without telling users to call actions', () => {

  const prompt = readFileSync(
    new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url),
    'utf8'
  ).replace(/\r\n/g, '\n');

  assert.match(prompt, /Action: analyze-remediation/);

  assert.match(prompt, /M4 Remediation Intelligence\n\s+\(analyze-remediation/);

  assert.match(prompt, /never write action names in\s+your answer/);

  assert.doesNotMatch(prompt, /M4 Remediation\s+Intelligence, M5 Release Confidence and\s+S1-S3 are not yet available/);

});


test('The panel exports the M4 Rovo handler and resolver', () => {

  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');

  assert.match(index, /analyzeRemediationForRovo/);

  assert.match(index, /registerRemediationResolvers\(resolver\)/);

});


// ---------------------------------------------------------------------
// Panel selectors
// ---------------------------------------------------------------------

test('The Overview model lists the top open actions in backend order', () => {

  const result = m4Result();

  const model = selectRemediationOverview({ status: 'ready', result }, 3);

  assert.equal(model.status, 'ready');

  assert.equal(model.actions.length, 3);

  assert.deepEqual(
    model.actions.map(item => item.id),
    result.data.actions.filter(item => item.status !== 'done').slice(0, 3).map(item => item.id)
  );

  assert.equal(model.actions[0].priorityLabel, 'Must do before release');

  assert.equal(model.counts.mustDo, result.summary.actionsByPriority.P1);

  assert.equal(model.strategy.name, 'Reuse the proven fix from PAY-11');

  assert.ok(model.actions[0].evidence[0].startsWith('M4:evidence:rationale:'));

  assert.equal(model.remaining, result.summary.openActions - 3);

});


test('The Overview model reports loading and unavailable states', () => {

  assert.equal(selectRemediationOverview({ status: 'loading' }).message, 'Planning mitigations…');

  assert.equal(selectRemediationOverview({ status: 'idle' }).actions.length, 0);

  assert.equal(
    selectRemediationOverview({ status: 'unavailable', error: 'No snapshot.' }).message,
    'No snapshot.'
  );

  assert.equal(describeRemediation({ status: 'loading' }), 'Planning mitigations…');

  assert.equal(describeRemediation({ status: 'unavailable' }), 'Unavailable');

});


test('Plan phases and the mitigation overlay come straight from the result', () => {

  const result = m4Result();

  const phases = selectPlanPhases(result);

  const listed = phases.flatMap(phase => phase.actions.map(item => item.id));

  assert.equal(new Set(listed).size, listed.length);

  assert.equal(listed.length, result.data.actions.length);

  const overlay = selectMitigationOverlay(result);

  assert.deepEqual(overlay.highlightedNodeIds, result.graphOverlay.highlightedNodeIds);

  assert.ok(overlay.annotations.every(item => item.nodeId));

  assert.equal(selectMitigationOverlay({ graphOverlay: { highlightedNodeIds: [] } }), null);

  assert.match(describeRemediation({ status: 'ready', result }), /open actions? · \d+ before release · Remaining risk: high/);

});


test('Rollout actions are worded as rollout work in the panel and for Rovo', () => {

  const result = m4Result();

  const rollout = result.data.actions.filter(item => item.phase === 'during-release' && item.status !== 'done');

  assert.ok(rollout.length > 0);

  for (const item of rollout) {
    assert.match(priorityLabelFor(item), /during rollout/i);
  }

  const serialized = serializeRemediationForRovo(result);

  for (const item of serialized.actions.filter(entry => rollout.some(r => r.title === entry.title))) {
    assert.match(item.priority, /during rollout/i);
  }

  assert.equal(priorityLabelFor({ priority: { level: 'P1' }, phase: 'before-release' }), 'Must do before release');

});
