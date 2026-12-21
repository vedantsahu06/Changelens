/**
 * M5 — Release Confidence: analyzer, conditions, scoring, verdicts,
 * graph overlay, reassessment and orchestration.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeReleaseConfidence,
  compareAssessments,
  compactAssessment
} from '../src/modules/release-confidence/index.js';

import {
  selectBaseline,
  nextRecord
} from '../src/modules/release-confidence/services/reassessment.service.js';

import {
  classifyRisk
} from '../src/modules/release-confidence/services/condition.service.js';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  runAnalysis,
  DEFAULT_ANALYZERS
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  getModuleDependencies,
  getOptionalModuleDependencies
} from '../src/shared/contracts/module-registry.js';

import { createSnapshot } from './fixtures/incident-memory-snapshot.mjs';


const SNAPSHOT_ID = 'snapshot-m5-test';


// ---------------------------------------------------------------------
// Synthetic inputs
// ---------------------------------------------------------------------

function snapshot({ invalid = false } = {}) {

  return {
    issueKey: 'PAY-42',
    context: { jira: { issue: { key: 'PAY-42', summary: 'Change retry policy' } } },
    validation: { status: invalid ? 'invalid' : 'valid' },
    graph: {
      nodes: [
        { id: 'issue:PAY-42' },
        { id: 'issue:PAY-7' },
        { id: 'issue:OPS-1' },
        { id: 'service:payments' }
      ],
      edges: [
        { id: 'e1', source: 'issue:PAY-42', target: 'issue:PAY-7' },
        { id: 'e2', source: 'issue:PAY-42', target: 'issue:OPS-1' },
        { id: 'e3', source: 'issue:OPS-1', target: 'service:payments' }
      ]
    }
  };

}


function m1({ status = 'completed', blockers = [] } = {}) {

  return createModuleResult({
    module: 'M1',
    snapshotId: SNAPSHOT_ID,
    status,
    graphOverlay: { highlightedEdgeIds: ['e1', 'e3'] },
    data: {
      blockers,
      footprint: { releases: [{ id: '10', name: 'v8.4', released: false }] }
    }
  });

}


function m2({ status = 'completed' } = {}) {

  return createModuleResult({
    module: 'M2',
    snapshotId: SNAPSHOT_ID,
    status,
    graphOverlay: { highlightedEdgeIds: ['e2'] }
  });

}


function action(id, { level = 'P2', phase = 'before-release', status = 'proposed', rank = 1, type = 'test' } = {}) {

  return {
    id: `M4:action:${id}`,
    title: `Action ${id}`,
    type,
    rank,
    phase,
    status,
    completionCriteria: `Action ${id} is complete.`,
    owner: null,
    priority: { level: status === 'done' ? 'done' : level }
  };

}


function risk(id, { severity = 'high', status = 'unaddressed', category = 'historical-failure', source = 'M2', actionIds = [], entityIds = [], sourceFindingId = null } = {}) {

  return {
    id: `M4:risk:${id}`,
    source,
    sourceFindingId,
    category,
    severity,
    title: `Risk ${id}`,
    description: null,
    status,
    actionIds,
    entityIds,
    evidenceRefs: []
  };

}


function m4({ risks = [], actions = [], status = 'completed' } = {}) {

  return createModuleResult({
    module: 'M4',
    snapshotId: SNAPSHOT_ID,
    status,
    summary: { risksIdentified: risks.length },
    data: { risks, actions }
  });

}


function m3({ status = 'completed', findings = [], obligations = [] } = {}) {

  return createModuleResult({
    module: 'M3',
    snapshotId: SNAPSHOT_ID,
    status,
    findings,
    data: { obligations }
  });

}


function run(dependencies, options = {}) {

  return analyzeReleaseConfidence({
    snapshot: options.snapshot || snapshot(),
    snapshotId: SNAPSHOT_ID,
    dependencies
  });

}


function deepFreeze(value) {

  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }

  return value;

}


const conditionFor = (result, id) => result.data.conditions.find(item => item.id === `M5:condition:${id}`);


// ---------------------------------------------------------------------
// Registry and orchestration
// ---------------------------------------------------------------------

test('M5 requires M1, M2 and M4, uses M3, S1 and S2 optionally and is registered', () => {

  assert.deepEqual(getModuleDependencies('M5'), ['M0', 'M1', 'M2', 'M4']);

  assert.deepEqual(getOptionalModuleDependencies('M5'), ['M3', 'S1', 'S2']);

  assert.equal(DEFAULT_ANALYZERS.M5, analyzeReleaseConfidence);

});


test('The orchestrator runs every upstream module once and reuses precomputed M2', () => {

  const calls = [];

  const counted = Object.fromEntries(
    Object.entries(DEFAULT_ANALYZERS).map(([id, analyzer]) => [id, input => {
      calls.push(id);
      return analyzer(input);
    }])
  );

  const fixture = createSnapshot();

  const first = runAnalysis(fixture, { modules: ['M2'] });

  calls.length = 0;

  const analysis = runAnalysis(fixture, {
    analyzers: counted,
    modules: ['M5'],
    precomputed: { M2: first.modules.M2 }
  });

  // M3 (an optional dependency of M4 and M5) now runs too, once.
  assert.deepEqual(calls.sort(), ['M1', 'M3', 'M4', 'M5']);

  assert.equal(analysis.modules.M2, first.modules.M2);

  assert.equal(analysis.modules.M5.status, 'partial');

});


// ---------------------------------------------------------------------
// Real pipeline on the payment fixture: counts agree with M4
// ---------------------------------------------------------------------

test('On the payment fixture M5 is blocked and agrees with the M4 plan', () => {

  // Without governance results (M3 unavailable), so governance is reported
  // as not verified.
  const { M3, ...withoutGovernance } = DEFAULT_ANALYZERS;

  const analysis = runAnalysis(createSnapshot(), { modules: ['M5'], analyzers: withoutGovernance });

  const plan = analysis.modules.M4;

  const result = analysis.modules.M5;

  assert.equal(validateModuleResult(result).valid, true);

  assert.equal(result.summary.verdict, 'blocked');

  assert.equal(result.summary.verdictLabel, 'Blocked');

  // One condition per M4 risk: the risk count is M4's.
  assert.equal(result.summary.risks.total, plan.summary.risksIdentified);

  assert.equal(
    result.data.conditions.filter(item => item.isRisk).length,
    plan.data.risks.length
  );

  // Must-do counts agree with M4.
  assert.equal(result.summary.mustDoBeforeRelease, plan.summary.mustDoBeforeRelease);

  // Gate counts add up.
  const { blockers, warnings, unverified, advisories, passed, conditions } = result.summary;

  assert.equal(blockers + warnings + unverified + advisories + passed, conditions);

  assert.equal(result.summary.blockers, result.data.conditions.filter(item => item.gate === 'blocker').length);

  // Every blocker is backed by an open must-do-before-release action.
  for (const condition of result.data.conditions.filter(item => item.gate === 'blocker')) {
    assert.ok(
      condition.actions.some(item => item.priority === 'P1' && item.phase === 'before-release' && item.status !== 'done'),
      condition.title
    );
  }

  // Next steps are M4 actions, in plan order.
  const ranks = result.data.nextSteps.map(step => step.rank);

  assert.deepEqual(ranks, [...ranks].sort((left, right) => left - right));

  const titles = new Set(plan.data.actions.map(item => item.title));

  assert.ok(result.data.nextSteps.every(step => titles.has(step.title)));

  // Governance is not verified without M3.
  assert.equal(conditionFor(result, 'governance-unassessed').gate, 'unknown');

  assert.equal(result.summary.governanceAssessed, false);

  assert.ok(result.limitations.some(item => item.code === 'GOVERNANCE_UNAVAILABLE'));

  // The score is explained as a completion measure, never a probability.
  assert.ok(result.summary.readinessScore >= 0 && result.summary.readinessScore <= 100);

  assert.match(result.summary.scoreMeaning, /not a probability/);

  assert.ok(result.limitations.some(item => item.code === 'SCORE_IS_NOT_PROBABILITY'));

});


test('Every finding references evidence that exists in the result', () => {

  const result = runAnalysis(createSnapshot(), { modules: ['M5'] }).modules.M5;

  const evidenceIds = new Set(result.evidence.map(item => item.id));

  for (const finding of result.findings) {
    const own = finding.evidenceRefs.filter(ref => ref.startsWith('M5:'));
    assert.ok(own.length > 0, finding.id);
    assert.ok(own.every(ref => evidenceIds.has(ref)), finding.id);
  }

  assert.equal(result.findings[0].id, 'M5:verdict');

  assert.equal(new Set(result.findings.map(item => item.id)).size, result.findings.length);

});


// ---------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------

test('Ready for human approval when every risk is covered and governance is met', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3({ obligations: [{ id: 'gov-1', title: 'Security review', status: 'approved', severity: 'high' }] }),
    M4: m4({
      risks: [risk('history:OPS-1', { status: 'addressed', actionIds: ['M4:action:a'] })],
      actions: [action('a', { status: 'done' })]
    })
  });

  assert.equal(result.status, 'completed');

  assert.equal(result.summary.verdict, 'ready');

  assert.equal(result.summary.readinessScore, 100);

  assert.match(result.summary.headline, /Confirm the completed work/);

  assert.equal(conditionFor(result, 'governance-met:gov-1').gate, 'passed');

  assert.equal(result.data.decisionRecord.requiresHumanApproval, true);

  assert.equal(result.data.decisionRecord.status, 'awaiting-human-decision');

});


test('Conditional when only should-do actions remain', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [risk('postmortem:9', { severity: 'medium', category: 'postmortem', actionIds: ['M4:action:a'] })],
      actions: [action('a', { level: 'P2' })]
    })
  });

  assert.equal(result.summary.verdict, 'conditional');

  assert.equal(result.summary.warnings, 1);

  assert.equal(result.summary.blockers, 0);

});


test('Not enough evidence when only unverified areas remain', () => {

  const result = run({
    M1: m1({ status: 'partial' }),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [risk('evidence-gap:M1', { severity: 'unknown', category: 'evidence-gap', source: 'M1', actionIds: ['M4:action:gap'] })],
      actions: [action('gap', { level: 'P2', type: 'evidence-gap' })]
    })
  });

  assert.equal(result.summary.verdict, 'unknown');

  assert.equal(conditionFor(result, 'evidence-gap:M1').gate, 'unknown');

  assert.equal(conditionFor(result, 'evidence-gap:M1').dimension, 'impact');

  assert.ok(result.summary.readinessScore < 100);

});


test('Without M3 and without risks the verdict is not ready: governance is not verified', () => {

  const result = run({ M1: m1(), M2: m2(), M4: m4() });

  assert.equal(result.status, 'partial');

  assert.equal(result.summary.verdict, 'unknown');

  assert.equal(result.summary.risks.total, 0);

  assert.equal(result.summary.unverified, 1);

  // Validation earns no credit for an unverified area: 100 - 25.
  assert.equal(result.summary.readinessScore, 75);

});


test('Blocked when an open must-do-before-release action mitigates a risk', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [risk('blocker:PAY-7', { category: 'blocker', source: 'M1', actionIds: ['M4:action:dep'], entityIds: ['issue:PAY-7'] })],
      actions: [action('dep', { level: 'P1', type: 'dependency' })]
    })
  });

  assert.equal(result.summary.verdict, 'blocked');

  assert.equal(conditionFor(result, 'blocker:PAY-7').dimension, 'dependency');

  assert.match(result.summary.headline, /Start with: Action dep/);

  assert.equal(result.findings[0].severity, 'high');

});


test('An invalid snapshot cannot be assessed', () => {

  const result = run({ M1: m1(), M2: m2(), M4: m4() }, { snapshot: snapshot({ invalid: true }) });

  assert.equal(result.summary.verdict, 'invalid');

});


// ---------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------

test('Gate rules follow the plan priorities and phases', () => {

  const open = (level, phase = 'before-release') => [action('x', { level, phase })];

  assert.equal(classifyRisk(risk('a'), open('P1')).gate, 'blocker');

  // A required rollout step is not a pre-release blocker.
  assert.equal(classifyRisk(risk('a', { severity: 'high' }), open('P1', 'during-release')).gate, 'warning');

  assert.equal(classifyRisk(risk('a', { severity: 'low' }), open('P1', 'during-release')).gate, 'advisory');

  assert.equal(classifyRisk(risk('a', { severity: 'medium' }), open('P2')).gate, 'warning');

  assert.equal(classifyRisk(risk('a', { severity: 'low' }), open('P3', 'after-release')).gate, 'advisory');

  assert.equal(classifyRisk(risk('a', { severity: 'unknown' }), open('P2')).gate, 'unknown');

  // A blocker stays a blocker while its work is under way.
  const inProgress = classifyRisk(risk('a', { status: 'in-progress' }), [action('x', { level: 'P1', status: 'in-progress' })]);

  assert.deepEqual([inProgress.gate, inProgress.progress], ['blocker', 'in-progress']);

  assert.equal(classifyRisk(risk('a', { status: 'addressed' }), [action('x', { status: 'done' })]).gate, 'passed');

});


test('Governance items M3 could not check are not verified, satisfied ones pass', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3({
      findings: [
        { id: 'gov-runbook', title: 'Runbook update', severity: 'medium', status: 'unverified', evidenceRefs: [] },
        { id: 'gov-review', title: 'Mobile review', severity: 'medium', status: 'done', evidenceRefs: [] }
      ]
    }),
    M4: m4({
      risks: [risk('governance:gov-runbook', { severity: 'medium', category: 'governance', source: 'M3', sourceFindingId: 'gov-runbook', actionIds: ['M4:action:gov'] })],
      actions: [action('gov', { level: 'P2', type: 'governance' })]
    })
  });

  assert.equal(conditionFor(result, 'governance:gov-runbook').gate, 'unknown');

  assert.equal(conditionFor(result, 'governance-met:gov-review').gate, 'passed');

  assert.equal(conditionFor(result, 'governance-unassessed'), undefined);

  assert.equal(result.summary.governanceAssessed, true);

});


test('Resolved prerequisites are passed checks, not risks', () => {

  const result = run({
    M1: m1({ blockers: [{ key: 'PAY-7', summary: 'Gateway upgrade', state: 'resolved', direct: true }] }),
    M2: m2(),
    M3: m3(),
    M4: m4()
  });

  const condition = conditionFor(result, 'prerequisite-done:PAY-7');

  assert.equal(condition.gate, 'passed');

  assert.equal(condition.isRisk, false);

  assert.equal(result.summary.risks.total, 0);

  assert.equal(result.summary.verdict, 'ready');

});


// ---------------------------------------------------------------------
// Score
// ---------------------------------------------------------------------

test('The score is the weighted completion of the dimensions', () => {

  // Historical: one high risk with work under way (credit 0.25).
  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [risk('history:OPS-1', { status: 'in-progress', actionIds: ['M4:action:a'] })],
      actions: [action('a', { level: 'P2', status: 'in-progress' })]
    })
  });

  const historical = result.data.dimensions.find(item => item.id === 'historical');

  assert.equal(historical.completion, 25);

  // 30 + 25 x 0.25 + 25 + 20 = 81.25
  assert.equal(result.summary.readinessScore, 81);

  const weights = result.data.dimensions.reduce((sum, item) => sum + item.weight, 0);

  assert.equal(weights, 100);

  const scoreEvidence = result.evidence.find(item => item.id === 'M5:evidence:readiness-score');

  assert.match(scoreEvidence.description, /not a probability/);

});


test('Blockers decide the verdict regardless of a high score', () => {

  const risks = [risk('blocker:PAY-7', { severity: 'low', category: 'blocker', source: 'M1', actionIds: ['M4:action:dep'] })];

  for (let index = 0; index < 8; index += 1) {
    risks.push(risk(`history:H-${index}`, { status: 'addressed', actionIds: ['M4:action:done'] }));
  }

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({ risks, actions: [action('dep', { level: 'P1', type: 'dependency' }), action('done', { status: 'done' })] })
  });

  assert.ok(result.summary.readinessScore >= 80);

  assert.equal(result.summary.verdict, 'blocked');

});


// ---------------------------------------------------------------------
// Inputs and purity
// ---------------------------------------------------------------------

test('Missing required inputs, snapshot mismatches and missing IDs are reported', () => {

  const missing = run({ M1: m1(), M2: m2() });

  assert.equal(missing.status, 'failed');

  assert.equal(missing.limitations[0].code, 'REQUIRED_INPUT_UNAVAILABLE');

  const other = createModuleResult({ module: 'M4', snapshotId: 'another', status: 'completed', data: {} });

  assert.equal(run({ M1: m1(), M2: m2(), M4: other }).limitations[0].code, 'INPUT_SNAPSHOT_MISMATCH');

  assert.throws(() => analyzeReleaseConfidence({ snapshot: snapshot(), snapshotId: '' }));

  const noChange = analyzeReleaseConfidence({ snapshot: {}, snapshotId: SNAPSHOT_ID, dependencies: { M1: m1(), M2: m2(), M4: m4() } });

  assert.equal(noChange.limitations[0].code, 'CHANGE_UNAVAILABLE');

});


test('M5 never modifies its inputs and is deterministic', () => {

  const dependencies = deepFreeze({
    M1: m1({ blockers: [{ key: 'PAY-7', state: 'resolved', direct: true }] }),
    M2: m2(),
    M4: m4({
      risks: [risk('history:OPS-1', { actionIds: ['M4:action:a'], entityIds: ['issue:OPS-1'] })],
      actions: [action('a', { level: 'P1' })]
    })
  });

  const frozenSnapshot = deepFreeze(snapshot());

  const first = analyzeReleaseConfidence({ snapshot: frozenSnapshot, snapshotId: SNAPSHOT_ID, dependencies });

  const second = analyzeReleaseConfidence({ snapshot: frozenSnapshot, snapshotId: SNAPSHOT_ID, dependencies });

  assert.equal(first.data.decisionRecord.id, second.data.decisionRecord.id);

  assert.deepEqual(first.summary, second.summary);

});


// ---------------------------------------------------------------------
// Graph overlay
// ---------------------------------------------------------------------

test('The Release Readiness overlay shows remaining risk on known entities only', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [
        risk('history:OPS-1', { actionIds: ['M4:action:a'], entityIds: ['issue:OPS-1', 'issue:MISSING-1'] }),
        risk('service:payments', { severity: 'unknown', category: 'service', source: 'M1', actionIds: ['M4:action:b'], entityIds: ['service:payments'] }),
        risk('history:PAY-7', { status: 'addressed', actionIds: ['M4:action:c'], entityIds: ['issue:PAY-7'] })
      ],
      actions: [action('a', { level: 'P1' }), action('b', { level: 'P2' }), action('c', { status: 'done' })]
    })
  });

  const overlay = result.graphOverlay;

  assert.ok(overlay.highlightedNodeIds.includes('issue:OPS-1'));

  assert.ok(overlay.highlightedNodeIds.includes('service:payments'));

  // Cleared conditions and unknown entities are not highlighted.
  assert.ok(!overlay.highlightedNodeIds.includes('issue:PAY-7'));

  assert.ok(!overlay.highlightedNodeIds.includes('issue:MISSING-1'));

  assert.ok(result.limitations.some(item => item.code === 'GRAPH_REFERENCE_MISSING'));

  const label = id => overlay.annotations.find(item => item.nodeId === id)?.label;

  assert.equal(label('issue:OPS-1'), 'Blocks release');

  assert.equal(label('service:payments'), 'Not verified');

  assert.equal(label('issue:PAY-42'), 'Blocked');

  // Only edges between highlighted entities (e1 touches the cleared PAY-7).
  assert.deepEqual(overlay.highlightedEdgeIds.sort(), ['e2', 'e3']);

});


// ---------------------------------------------------------------------
// Reassessment
// ---------------------------------------------------------------------

test('Reassessment lists cleared, new and changed conditions and the score change', () => {

  const before = {
    snapshotId: 's1',
    assessedAt: '2026-12-01T00:00:00.000Z',
    verdict: 'blocked',
    readinessScore: 40,
    conditions: [
      { id: 'c1', title: 'Idempotency test', gate: 'blocker' },
      { id: 'c2', title: 'Runbook', gate: 'warning' },
      { id: 'c3', title: 'Mobile review', gate: 'warning' }
    ]
  };

  const after = {
    snapshotId: 's2',
    assessedAt: '2026-12-02T00:00:00.000Z',
    verdict: 'conditional',
    readinessScore: 70,
    conditions: [
      { id: 'c1', title: 'Idempotency test', gate: 'passed' },
      { id: 'c3', title: 'Mobile review', gate: 'unknown' },
      { id: 'c4', title: 'New dependency', gate: 'warning' }
    ]
  };

  const diff = compareAssessments(before, after);

  assert.deepEqual(diff.cleared.map(item => item.id).sort(), ['c1', 'c2']);

  assert.deepEqual(diff.added.map(item => item.id), ['c4']);

  assert.deepEqual(diff.changed.map(item => [item.id, item.from, item.to]), [['c3', 'warning', 'unknown']]);

  assert.equal(diff.scoreChange, 30);

  assert.equal(diff.verdictChanged, true);

  assert.equal(diff.unchanged, false);

  assert.equal(compareAssessments(null, after), null);

  assert.equal(compareAssessments(after, after).unchanged, true);

});


test('Reloading the same snapshot keeps comparing with the assessment before it', () => {

  const older = { snapshotId: 's1', conditions: [] };

  const current = { snapshotId: 's2', conditions: [] };

  const record = nextRecord({ current: older, previous: null }, current);

  assert.deepEqual(record, { current, previous: older });

  assert.equal(selectBaseline(record, 's2'), older);

  assert.equal(selectBaseline(record, 's3'), current);

  assert.deepEqual(nextRecord(record, { ...current, verdict: 'ready' }).previous, older);

  assert.equal(selectBaseline(null, 's1'), null);

});


test('Compact assessments keep only identifiers, titles and gates', () => {

  const result = runAnalysis(createSnapshot(), { modules: ['M5'] }).modules.M5;

  const compact = compactAssessment(result);

  assert.equal(compact.snapshotId, result.snapshotId);

  assert.equal(compact.verdict, 'blocked');

  assert.deepEqual(Object.keys(compact.conditions[0]).sort(), ['gate', 'id', 'title']);

  assert.ok(JSON.stringify(compact).length < 20000);

});


test('A low or medium risk is not a blocker just because a shared must-do action covers it', () => {

  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [
        risk('history:PLAT-1', { severity: 'high', actionIds: ['M4:action:fix'] }),
        risk('unverified-safeguard:retry', { severity: 'medium', category: 'unverified-safeguard', actionIds: ['M4:action:fix'] }),
        risk('unverified-safeguard:external', { severity: 'low', category: 'unverified-safeguard', actionIds: ['M4:action:fix'] })
      ],
      actions: [action('fix', { level: 'P1', type: 'fix-reuse' })]
    })
  });

  assert.equal(conditionFor(result, 'history:PLAT-1').gate, 'blocker');

  const low = conditionFor(result, 'unverified-safeguard:external');

  assert.equal(low.gate, 'warning');

  assert.match(low.reason, /does not block release/);

  assert.equal(conditionFor(result, 'unverified-safeguard:retry').gate, 'warning');

  assert.equal(result.summary.blockers, 1);

});


test('Every must-do action still clears at least one blocker', () => {

  // Only medium and low risks behind a must-do action: the most severe one
  // blocks, so "must do before release" never sits next to "no blockers".
  const result = run({
    M1: m1(),
    M2: m2(),
    M3: m3(),
    M4: m4({
      risks: [
        risk('postmortem:1', { severity: 'medium', category: 'postmortem', actionIds: ['M4:action:fix'] }),
        risk('similar:2', { severity: 'low', category: 'similar-history', actionIds: ['M4:action:fix'] })
      ],
      actions: [action('fix', { level: 'P1' })]
    })
  });

  assert.equal(result.summary.verdict, 'blocked');

  assert.equal(conditionFor(result, 'postmortem:1').gate, 'blocker');

  assert.match(conditionFor(result, 'postmortem:1').reason, /most serious risk it addresses/);

  assert.equal(conditionFor(result, 'similar:2').gate, 'warning');

});
