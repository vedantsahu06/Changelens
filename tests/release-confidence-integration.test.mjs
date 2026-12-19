/**
 * M5 — Release Confidence: request handler, assessment storage, Rovo
 * action and serializer, manifest/prompt registration, panel selectors
 * and cross-module consistency of the panel.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createReleaseConfidenceRequestHandler
} from '../src/modules/release-confidence/services/release-confidence-request.service.js';

import {
  ReleaseAssessmentRepository
} from '../src/modules/release-confidence/repositories/assessment.repository.js';

import {
  createReleaseConfidenceAction
} from '../src/rovo/services/release-confidence-action.service.js';

import {
  serializeReleaseConfidenceForRovo
} from '../src/rovo/services/release-confidence-serializer.service.js';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';

import {
  runAnalysis,
  DEFAULT_ANALYZERS
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  createModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  selectReleaseOverview,
  selectConditionGroups,
  selectReleaseOverlay,
  describeReleaseConfidence,
  describeBlockers,
  describeReassessment,
  selectUnmappedConditions
} from '../static/hello-world/src/utils/releaseConfidenceSelectors.js';

import {
  pageExcerpt,
  formatPrimitive
} from '../static/hello-world/src/utils/evidenceFormat.js';

import {
  selectRemediationOverview
} from '../static/hello-world/src/utils/remediationSelectors.js';

import { buildOverviewModel } from '../static/hello-world/src/utils/overviewModel.js';
import { selectOverview } from '../static/hello-world/src/utils/contextSelectors.js';

import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';


const QUIET = { warn() {}, error() {}, log() {} };

const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';

const CONTEXT = {
  principal: { accountId: 'test-account' },
  installation: { contexts: [{ cloudId: CLOUD_ID }] }
};


function repository({ stored = true, ageMs = 60 * 1000, fail = false, snapshotId = TEST_SNAPSHOT_ID } = {}) {

  const state = {
    calls: [],
    saved: [],
    stored: stored
      ? {
          snapshotId,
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
    async get(accountId, issueKey, id) {
      state.calls.push(['get', accountId, issueKey, id]);
      if (fail) throw new Error('integrity');
      return state.stored?.snapshotId === id ? state.stored : null;
    },
    async save(snapshot, accountId) {
      state.saved.push(accountId);
      const createdAt = new Date().toISOString();
      state.stored = { snapshotId, createdAt, snapshot };
      return { snapshotId, createdAt };
    }
  };

}


function memoryStorage({ fail = false } = {}) {

  const values = new Map();

  return {
    values,
    async get(key) {
      if (fail) throw new Error('storage down');
      return values.get(key);
    },
    async set(key, value) {
      if (fail) throw new Error('storage down');
      values.set(key, JSON.parse(JSON.stringify(value)));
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


function handlerWith(options = {}) {

  return createReleaseConfidenceRequestHandler({
    snapshotRepository: options.repository || repository(),
    assessmentRepository: options.assessmentRepository ?? null,
    incidentMemoryHandler: options.incidentMemoryHandler || null,
    analyze: options.analyze,
    governanceProvider: options.governanceProvider,
    logger: QUIET
  });

}


function m5Analysis() {

  const snapshot = {
    ...createSnapshot(),
    persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID }
  };

  // Without governance results (M3 unavailable): these tests cover how
  // unverified governance is reported to Rovo and the graph view.
  const { M3, ...withoutGovernance } = DEFAULT_ANALYZERS;

  return runAnalysis(snapshot, { modules: ['M5'], analyzers: withoutGovernance });

}


// ---------------------------------------------------------------------
// Request handler (panel resolver)
// ---------------------------------------------------------------------

test('The request handler returns the verdict and the M4 plan of the same run', async () => {

  const repo = repository();

  const response = await handlerWith({ repository: repo })(request());

  assert.equal(response.success, true);

  assert.equal(response.module, 'M5');

  assert.equal(response.result.module, 'M5');

  assert.equal(response.result.snapshotId, TEST_SNAPSHOT_ID);

  assert.equal(response.remediation.module, 'M4');

  assert.equal(response.remediation.snapshotId, TEST_SNAPSHOT_ID);

  // Same run: M5's risk count is the plan's.
  assert.equal(response.result.summary.risks.total, response.remediation.summary.risksIdentified);

  // No stored governance state: the stateless M3 evaluation is used.
  assert.ok(['completed', 'partial'].includes(response.upstream.M3));

  // The same run's M3 result is returned for the panel graph view.
  assert.equal(response.governance.module, 'M3');
  assert.equal(response.governance.snapshotId, TEST_SNAPSHOT_ID);

  assert.equal(response.upstream.M4, 'partial');

  assert.ok(repo.state.calls.every(call => call[1] === 'test-account' && call[2] === 'PAY-10'));

  assert.equal(repo.state.stored.snapshot.persistence, undefined);

});


test('The request handler runs M2 once, with its postmortem search, for exactly this snapshot', async () => {

  const searched = [];

  const handler = createReleaseConfidenceRequestHandler({
    snapshotRepository: repository(),
    postmortemSearchAdapter: {
      async search(keys) {
        searched.push(keys);
        return { status: 'collected', documents: [], searchedKeys: keys };
      }
    },
    logger: QUIET
  });

  const response = await handler(request({ payload: { snapshotId: TEST_SNAPSHOT_ID } }));

  assert.equal(response.success, true);

  assert.equal(searched.length, 1);

  assert.ok(response.result.data.inputs.M2.used);

});


test('The request handler stores assessments and reports changes on the next one', async () => {

  const storage = memoryStorage();

  const assessmentRepository = new ReleaseAssessmentRepository({ storage });

  const first = await handlerWith({ assessmentRepository })(request());

  assert.equal(first.result.data.reassessment, null);

  assert.equal(storage.values.size, 1);

  // A new snapshot of the same issue.
  const second = await handlerWith({
    assessmentRepository,
    repository: repository({ snapshotId: 'f'.repeat(32) })
  })(request());

  const diff = second.result.data.reassessment;

  assert.ok(diff);

  assert.equal(diff.previousSnapshotId, TEST_SNAPSHOT_ID);

  assert.equal(diff.unchanged, true);

  assert.equal(describeReassessment(diff), 'No change since the previous assessment.');

  const record = [...storage.values.values()][0];

  assert.equal(record.previous.snapshotId, TEST_SNAPSHOT_ID);

  assert.equal(record.current.snapshotId, 'f'.repeat(32));

});


test('Assessment storage problems never fail the analysis', async () => {

  const response = await handlerWith({
    assessmentRepository: new ReleaseAssessmentRepository({ storage: memoryStorage({ fail: true }) })
  })(request());

  assert.equal(response.success, true);

  assert.equal(response.result.data.reassessment, null);

});


test('Assessment records are scoped per user and issue without exposing them', () => {

  const repo = new ReleaseAssessmentRepository({ storage: memoryStorage() });

  const key = repo.getKey('account-a', 'PAY-10');

  assert.match(key, /^release:assessment:[0-9a-f]{64}$/);

  assert.notEqual(key, repo.getKey('account-b', 'PAY-10'));

  assert.notEqual(key, repo.getKey('account-a', 'PAY-11'));

  assert.ok(!key.includes('account-a'));

  assert.throws(() => repo.getKey('', 'PAY-10'));

  assert.throws(() => new ReleaseAssessmentRepository({}));

});


test('The request handler rejects missing context and invalid snapshot IDs', async () => {

  const handler = handlerWith();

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

  assert.equal((await handlerWith({ repository: repository({ stored: false }) })(request())).error.code, 'SNAPSHOT_UNAVAILABLE');

  assert.equal((await handlerWith({ repository: repository({ fail: true }) })(request())).error.code, 'SNAPSHOT_INVALID');

});


test('The request handler explains when incident history is unavailable', async () => {

  const response = await handlerWith({
    incidentMemoryHandler: async () => ({
      success: false,
      error: { code: 'ANALYSIS_FAILED', message: 'Incident Memory analysis failed.' }
    })
  })(request());

  assert.equal(response.success, false);

  assert.equal(response.error.code, 'INCIDENT_MEMORY_UNAVAILABLE');

  assert.match(response.error.message, /incident history/);

});


test('The plan is still returned when the verdict cannot be produced', async () => {

  const response = await handlerWith({
    analyze: (snapshot, options) => {
      const analysis = runAnalysis(snapshot, options);
      analysis.modules.M5 = createModuleResult({
        module: 'M5',
        snapshotId: analysis.snapshotId,
        status: 'failed',
        limitations: [{ id: 'm5:x', code: 'MODULE_EXECUTION_FAILED', message: 'boom' }]
      });
      return analysis;
    }
  })(request());

  assert.equal(response.success, false);

  assert.equal(response.error.code, 'ANALYSIS_FAILED');

  assert.equal(response.remediation.module, 'M4');

});


test('The request handler hides unexpected errors', async () => {

  const response = await handlerWith({
    analyze: () => { throw new Error('secret internal detail'); }
  })(request());

  assert.equal(response.error.code, 'ANALYSIS_FAILED');

  assert.doesNotMatch(JSON.stringify(response), /secret internal detail/);

});


test('A failing governance provider does not abort the release assessment', async () => {

  const response = await handlerWith({
    governanceProvider: async () => {
      throw new Error('secret governance detail');
    }
  })(request());

  assert.equal(response.success, true);
  assert.equal(response.result.module, 'M5');
  assert.doesNotMatch(JSON.stringify(response), /secret governance detail/);
  assert.equal(response.upstream.M3, 'partial');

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

  return createReleaseConfidenceAction({
    authorizationService: authorization(options),
    snapshotRepository: options.repository || repository(),
    assessmentRepository: options.assessmentRepository || null,
    contextDiscoveryService: options.discovery || discovery(),
    requestHandler: options.requestHandler || null,
    logger: QUIET
  });

}


test('The Rovo action returns a serialised verdict from a fresh snapshot', async () => {

  const discoveryService = discovery();

  const result = await createAction({ discovery: discoveryService })(
    { issueKey: 'pay-10', context: { cloudId: CLOUD_ID } },
    CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.module, 'M5');

  assert.equal(result.issueKey, 'PAY-10');

  assert.equal(result.execution.contextMode, 'reused-recent-snapshot');

  assert.equal(discoveryService.calls.length, 0);

  assert.equal(result.releaseConfidence.name, 'Release Confidence');

  assert.match(result.releaseConfidence.verdict, /^Blocked/);

  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 96 * 1024);

});


test('The Rovo action discovers and persists context when none is fresh', async () => {

  const repo = repository({ ageMs: 60 * 60 * 1000 });

  const discoveryService = discovery();

  const result = await createAction({ repository: repo, discovery: discoveryService })(
    { issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } },
    CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.execution.contextMode, 'fresh-discovery');

  assert.deepEqual(repo.state.saved, ['test-account']);

});


test('The Rovo action rejects invalid keys, unauthorised issues and hides errors', async () => {

  assert.equal((await createAction()({ issueKey: 'not a key' }, CONTEXT)).error.code, 'INVALID_ISSUE_KEY');

  assert.equal(
    (await createAction({ authorized: false })({ issueKey: 'PAY-10' }, CONTEXT)).error.code,
    'ISSUE_NOT_ACCESSIBLE'
  );

  const failing = createAction({
    requestHandler: async () => ({ success: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: 'No snapshot.' } })
  });

  assert.equal(
    (await failing({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT)).error.code,
    'SNAPSHOT_UNAVAILABLE'
  );

  const throwing = createAction({ requestHandler: async () => { throw new Error('internal stack'); } });

  const result = await throwing({ issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } }, CONTEXT);

  assert.equal(result.error.code, 'RELEASE_CONFIDENCE_FAILED');

  assert.doesNotMatch(JSON.stringify(result), /internal stack/);

});


// ---------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------

test('The serializer uses plain wording and no internal identifiers or codes', () => {

  const serialized = serializeReleaseConfidenceForRovo(m5Analysis().modules.M5);

  const text = JSON.stringify(serialized);

  for (const raw of [
    'M5:condition', 'M5:decision', 'M4:action', 'M4:risk', 'M2:evidence', 'issue:PAY',
    '"blocker"', '"warning"', '"advisory"', '"passed"', '"unverified"', 'in-progress',
    '"P1"', '"P2"', 'GOVERNANCE_UNAVAILABLE', 'SCORE_IS_NOT_PROBABILITY', 'not_implemented',
    '"historical"', '"validation"', '"dependency"', 'evidence-gap', 'governance-unassessed'
  ]) {
    assert.ok(!text.includes(raw), `${raw} leaked`);
  }

  assert.match(serialized.verdict, /^Blocked/);

  assert.match(serialized.readinessScore.meaning, /not a probability/);

  assert.equal(serialized.counts.blockers, serialized.blockers.length);

  assert.ok(serialized.areas.length === 4);

  assert.ok(serialized.notVerified.some(item => /reviews and approvals/.test(item.condition)));

  assert.match(serialized.releaseDecision, /authorised engineer/);

  assert.ok(serialized.interpretationGuidance.some(line => /never call it a probability/.test(line)));

  assert.equal(serialized.changesSinceLastAssessment, 'This is the first assessment for this issue.');

});


// ---------------------------------------------------------------------
// Manifest, prompt and entry points
// ---------------------------------------------------------------------

test('The manifest registers the M5 Rovo action within Forge limits', () => {

  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  assert.match(manifest, /- key: rovo-release-handler\n\s+handler: index\.assessReleaseConfidenceForRovo/);

  assert.match(manifest, /actions:\n(\s+- [a-z-]+\n)*\s+- assess-release-confidence/);

  const block = manifest.split('- key: assess-release-confidence')[1].split('\nresources:')[0];

  assert.match(block, /function: rovo-release-handler/);

  const description = block
    .split('description: >')[1]
    .split('inputs:')[0]
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ');

  assert.ok(description.length <= 255, `description is ${description.length} characters`);

  assert.ok('rovo-release-handler'.length <= 20);

});


test('The Rovo prompt describes M5 in plain terms and never as a probability', () => {

  const prompt = readFileSync(
    new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url),
    'utf8'
  ).replace(/\r\n/g, '\n');

  assert.match(prompt, /Action: assess-release-confidence/);

  assert.match(prompt, /M5 Release Confidence\n\s+\(assess-release-confidence/);

  assert.match(prompt, /not a probability/);

  assert.match(prompt, /ready\s+for human approval/);

  assert.doesNotMatch(prompt, /M5 Release Confidence\s+and S1-S3 are not yet available/);

  assert.doesNotMatch(prompt, /Do not claim that M3, M5/);

});


test('The app exports the M5 Rovo handler and registers the resolver', () => {

  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');

  assert.match(index, /assessReleaseConfidenceForRovo/);

  assert.match(index, /registerReleaseConfidenceResolvers\(resolver\)/);

  const resolver = readFileSync(new URL('../src/resolvers/release-confidence.resolver.js', import.meta.url), 'utf8');

  assert.match(resolver, /'analyzeReleaseConfidence'/);

  const hook = readFileSync(new URL('../static/hello-world/src/hooks/useReleaseAnalysis.js', import.meta.url), 'utf8');

  // The panel gets the plan and the verdict from one request.
  assert.match(hook, /invoke\('analyzeReleaseConfidence'/);

  assert.doesNotMatch(hook, /invoke\('analyzeRemediation'/);

});


// ---------------------------------------------------------------------
// Panel selectors and consistency
// ---------------------------------------------------------------------

test('The Overview card model mirrors the backend counts and order', () => {

  const analysis = m5Analysis();

  const result = analysis.modules.M5;

  const model = selectReleaseOverview({ status: 'ready', result });

  assert.equal(model.status, 'ready');

  assert.equal(model.verdictLabel, 'Blocked');

  assert.equal(model.tone, 'danger');

  assert.equal(model.score, result.summary.readinessScore);

  assert.equal(model.counts.blockers, result.summary.blockers);

  assert.equal(model.dimensions.length, 4);

  assert.ok(model.conditions.every(item => item.gate === 'blocker'));

  assert.ok(model.conditions[0].evidence[0].startsWith('M5:evidence:condition:'));

  assert.match(model.scoreMeaning, /not a probability/);

  // The card's must-do count and the plan's agree.
  const plan = selectRemediationOverview({ status: 'ready', result: analysis.modules.M4 });

  assert.equal(plan.counts.risks, result.summary.risks.total);

  assert.equal(plan.counts.mustDo, result.summary.mustDoBeforeRelease);

  assert.match(model.blockerSentence, new RegExp(`${result.summary.mustDoBeforeRelease} actions the mitigation plan marks "Must do before release"`));

});


test('Loading and unavailable states are plain', () => {

  assert.equal(selectReleaseOverview({ status: 'loading' }).message, 'Assessing release readiness…');

  assert.equal(selectReleaseOverview({ status: 'unavailable', error: 'No snapshot.' }).message, 'No snapshot.');

  assert.equal(describeReleaseConfidence({ status: 'idle' }), 'Assessing release readiness…');

  assert.equal(describeReleaseConfidence({ status: 'unavailable' }), 'Unavailable');

  assert.equal(describeBlockers({ blockers: 0 }), null);

  assert.equal(describeReassessment(null), null);

});


test('Condition groups, the overlay and the subtitle come straight from the result', () => {

  const result = m5Analysis().modules.M5;

  const groups = selectConditionGroups(result);

  assert.equal(groups[0].gate, 'blocker');

  const listed = groups.flatMap(group => group.conditions.map(item => item.id));

  assert.equal(listed.length, result.data.conditions.length);

  assert.equal(new Set(listed).size, listed.length);

  const overlay = selectReleaseOverlay(result);

  assert.deepEqual(overlay.highlightedNodeIds, result.graphOverlay.highlightedNodeIds);

  assert.ok(overlay.annotations.every(item => item.nodeId));

  assert.equal(selectReleaseOverlay({ graphOverlay: { highlightedNodeIds: [] } }), null);

  assert.match(
    describeReleaseConfidence({ status: 'ready', result }),
    new RegExp(`^Blocked · Readiness ${result.summary.readinessScore}/100 · ${result.summary.blockers} blockers$`)
  );

});


function releaseState(verdict, extra = {}) {

  return {
    status: 'ready',
    result: {
      summary: {
        verdict,
        headline: `${verdict} headline`,
        blockers: verdict === 'blocked' ? 2 : 0,
        mustDoBeforeRelease: verdict === 'blocked' ? 1 : 0,
        ...extra
      }
    }
  };

}


test('The Overview heading never contradicts the release verdict', () => {

  const overview = selectOverview(createSnapshot());

  const neutralMemory = { status: 'ready', result: { status: 'completed', summary: { historicalRisk: 'none-detected', relatedRisk: 'none-detected' }, data: {} } };

  // A calm overview (no blockers, no history) for the base heading.
  const calm = {
    ...overview,
    metrics: { ...overview.metrics, unresolvedBlockers: 0, unknownBlockers: 0, transitiveBlockers: 0, impactSeverity: 'low', unresolvedIncidents: 0 },
    unresolvedIncidents: [],
    graphIntegrity: 'passed',
    validationStatus: 'valid'
  };

  const base = buildOverviewModel(calm, neutralMemory).assessment;

  assert.equal(base.tone, 'success');

  const blocked = buildOverviewModel(calm, neutralMemory, releaseState('blocked')).assessment;

  assert.equal(blocked.tone, 'danger');

  assert.equal(blocked.title, 'Release blocked by open conditions');

  assert.match(blocked.description, /2 risks block release/);

  const conditional = buildOverviewModel(calm, neutralMemory, releaseState('conditional')).assessment;

  assert.equal(conditional.tone, 'warning');

  assert.equal(conditional.description, 'conditional headline');

  const unknown = buildOverviewModel(calm, neutralMemory, releaseState('unknown')).assessment;

  assert.equal(unknown.tone, 'neutral');

  assert.equal(unknown.title, base.title);

  const ready = buildOverviewModel(calm, neutralMemory, releaseState('ready')).assessment;

  assert.deepEqual(ready, base);

  // An alarming heading is kept as it is.
  const danger = buildOverviewModel(overview, neutralMemory, releaseState('ready')).assessment;

  assert.deepEqual(danger, buildOverviewModel(overview, neutralMemory).assessment);

});


test('Areas without any risk say so instead of showing a bare 100%', () => {

  const model = selectReleaseOverview({
    status: 'ready',
    result: {
      status: 'partial',
      summary: { verdict: 'blocked', readinessScore: 50 },
      data: {
        dimensions: [
          { id: 'impact', label: 'Impact mitigation', weight: 30, completion: 100, contribution: 30, conditions: 0, blockers: 0, warnings: 0, unknown: 0, advisories: 0 },
          { id: 'historical', label: 'Historical risk', weight: 25, completion: 20, contribution: 5, conditions: 2, blockers: 1, warnings: 1, unknown: 0, advisories: 0 }
        ],
        conditions: []
      }
    }
  });

  assert.equal(model.dimensions[0].valueLabel, 'Nothing found');

  assert.equal(model.dimensions[0].tone, 'neutral');

  assert.match(model.dimensions[0].hint, /No risks were found/);

  assert.equal(model.dimensions[1].valueLabel, '20%');

  assert.equal(model.dimensions[1].tone, 'danger');

});


test('Open conditions without a graph entity are listed for the graph view', () => {

  const result = m5Analysis().modules.M5;

  const graph = { nodes: [{ id: 'issue:PAY-10' }] };

  const unmapped = selectUnmappedConditions(result, graph);

  const open = result.data.conditions.filter(item => item.gate !== 'passed');

  // Only the root is in this graph, so every open condition is listed.
  assert.equal(unmapped.length, open.length);

  assert.ok(unmapped.some(item => /reviews and approvals/.test(item.title)));

  assert.equal(unmapped[0].gateLabel, 'Blocks release');

  // With every entity present, only conditions without entities remain.
  const full = { nodes: open.flatMap(item => item.entityIds).map(id => ({ id })) };

  assert.ok(selectUnmappedConditions(result, full).every(item =>
    open.find(condition => condition.id === item.id).entityIds.length === 0
  ));

});


test('Confluence page text is shown as a short excerpt, and discovery methods in words', () => {

  const text = '🔥 Overview\nName\nCheckout Error: Linked Value\n\nStatus\nACTIVE\nVersion\n2.8\n' + 'detail '.repeat(200);

  const excerpt = pageExcerpt(text);

  assert.match(excerpt, /^🔥 Overview · Name · Checkout Error: Linked Value · Status · ACTIVE/);

  assert.ok(excerpt.length <= 421);

  assert.ok(excerpt.endsWith('…'));

  assert.equal(pageExcerpt(''), null);

  assert.equal(formatPrimitive('cql_search'), 'Confluence keyword search');

  assert.equal(formatPrimitive('jira_remote_link'), 'Linked from the Jira issue');

});

test('M5 evaluates the same governance result used by the plan and preserves verified obligations', async () => {
  const calls = [];
  const governance = createModuleResult({
    module: 'M3', snapshotId: TEST_SNAPSHOT_ID, status: 'completed',
    summary: {total: 1},
    data: {obligations: [{id: 'gov-verified', title: 'Verified governance review', status: 'satisfied', severity: 'high'}]}
  });
  const handler = handlerWith({
    governanceProvider: async (request, snapshotId, m2) => {
      calls.push({issueKey: request.context.extension.issue.key, snapshotId, m2: m2.module});
      return governance;
    }
  });
  const result = await handler(request());
  assert.equal(result.success, true);
  assert.deepEqual(calls, [{issueKey: 'PAY-10', snapshotId: TEST_SNAPSHOT_ID, m2: 'M2'}]);
  assert.ok(result.result.data.conditions.some(condition => condition.title.includes('Verified governance review') && condition.gate === 'passed'));
  assert.ok(!result.remediation.data.risks.some(risk => risk.sourceFindingId === 'gov-verified'));
});

test('M5 does not pass missing governance coverage returned by the provider', async () => {
  const governance = createModuleResult({
    module: 'M3', snapshotId: TEST_SNAPSHOT_ID, status: 'partial',
    metadata: {unavailable: true}, limitations: [{
      id: 'm3:unavailable', code: 'GOVERNANCE_PREVIEW_UNAVAILABLE',
      source: 'M3', message: 'Governance cannot be checked.', affects: ['all']
    }]
  });
  const response = await handlerWith({governanceProvider: async () => governance})(request());
  assert.equal(response.success, true);
  assert.equal(response.result.summary.governanceAssessed, false);
  assert.ok(response.result.data.conditions.some(condition => condition.category === 'governance-unassessed' && condition.gate === 'unknown'));
});
