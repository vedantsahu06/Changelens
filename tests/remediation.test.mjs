/**
 * M4 — Remediation Intelligence.
 *
 * Runs the real M1 and M2 analyses on the shared fixtures and checks the
 * risk register, actions, priorities, strategies, plan, overlay and the
 * contract compliance of the M4 result.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runAnalysis,
  DEFAULT_ANALYZERS
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  analyzeRemediation,
  REMEDIATION_MODULE_ID,
  SAFEGUARD_PLAYBOOK
} from '../src/modules/remediation/index.js';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  getModuleDependencies,
  getOptionalModuleDependencies
} from '../src/shared/contracts/module-registry.js';

import {
  compareStrategies
} from '../src/modules/remediation/services/strategy.service.js';

import {
  prioritizeActions,
  assessRiskCoverage
} from '../src/modules/remediation/services/prioritization.service.js';

import {
  evaluateHistoricalFixes
} from '../src/modules/remediation/services/historical-fix.service.js';

import {
  FAILURE_MECHANISMS
} from '../src/modules/incident-memory/config/incident-memory.config.js';

import { buildFixtureSnapshot } from './fixtures/blast-radius.fixture.mjs';

import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';

import { platSnapshot } from './fixtures/plat-30-snapshot.mjs';


function withPersistence(snapshot, snapshotId = TEST_SNAPSHOT_ID) {

  return {
    ...snapshot,
    persistence: { status: 'persisted', snapshotId }
  };

}


function m4For(snapshot, options = {}) {

  const analysis = runAnalysis(snapshot, { modules: ['M4'], ...options });

  return { analysis, result: analysis.modules.M4 };

}


const blast = () => m4For(buildFixtureSnapshot());

const history = () => m4For(withPersistence(createSnapshot()));


function action(result, id) {

  return result.data.actions.find(item => item.id === id);

}


// ---------------------------------------------------------------------
// Registry and orchestration
// ---------------------------------------------------------------------

test('M4 requires M1 and M2 and uses M3 only when available', () => {

  assert.deepEqual(getModuleDependencies('M4'), ['M0', 'M1', 'M2']);

  assert.deepEqual(getOptionalModuleDependencies('M4'), ['M3']);

  assert.equal(REMEDIATION_MODULE_ID, 'M4');

});


test('The orchestrator runs M4 after M1, M2 and M3', () => {

  const { analysis, result } = blast();

  assert.deepEqual(Object.keys(analysis.modules), ['M1', 'M2', 'M3', 'M4']);

  assert.ok(['completed', 'partial'].includes(analysis.modules.M3.status));

  assert.equal(result.data.inputs.M3.used, true);

  assert.ok(['completed', 'partial'].includes(result.status));

  assert.equal(validateModuleResult(result).valid, true);

  assert.equal(result.snapshotId, analysis.snapshotId);

});


test('Without governance results the result is partial and says why', () => {

  // An analyzer set without M3 (as when governance is unavailable).
  const { M3, ...withoutGovernance } = DEFAULT_ANALYZERS;

  const { result } = m4For(withPersistence(createSnapshot()), { analyzers: withoutGovernance });

  assert.equal(result.status, 'partial');

  assert.ok(result.limitations.some(item => item.code === 'GOVERNANCE_UNAVAILABLE'));

  assert.equal(result.data.inputs.M3.used, false);

});


test('M4 is not executed when a required input fails', () => {

  const analysis = runAnalysis(buildFixtureSnapshot(), {
    modules: ['M4'],
    analyzers: {
      M1: () => { throw new Error('boom'); },
      M2: ({ snapshot, snapshotId }) => runAnalysis(snapshot, { modules: ['M2'] }).modules.M2,
      M4: analyzeRemediation
    }
  });

  assert.equal(analysis.modules.M1.status, 'failed');

  assert.equal(analysis.modules.M4.status, 'not_executed');

  assert.equal(analysis.modules.M4.limitations[0].code, 'DEPENDENCY_UNAVAILABLE');

});


test('A precomputed M2 result is used instead of running M2 again', () => {

  const snapshot = withPersistence(createSnapshot());

  const precomputedM2 = runAnalysis(snapshot, { modules: ['M2'] }).modules.M2;

  let m2Runs = 0;

  const analysis = runAnalysis(snapshot, {
    modules: ['M4'],
    precomputed: { M2: precomputedM2 },
    analyzers: {
      M1: runAnalysisModule('M1'),
      M2: () => { m2Runs += 1; throw new Error('should not run'); },
      M4: analyzeRemediation
    }
  });

  assert.equal(m2Runs, 0);

  assert.equal(analysis.modules.M2, precomputedM2);

  assert.ok(['completed', 'partial'].includes(analysis.modules.M4.status));

});


test('A precomputed result for another snapshot is ignored', () => {

  const snapshot = withPersistence(createSnapshot());

  const foreign = runAnalysis(
    withPersistence(createSnapshot(), '00000000-0000-4000-8000-000000000000'),
    { modules: ['M2'] }
  ).modules.M2;

  const analysis = runAnalysis(snapshot, {
    modules: ['M4'],
    precomputed: { M2: foreign }
  });

  assert.notEqual(analysis.modules.M2, foreign);

  assert.equal(analysis.modules.M2.snapshotId, TEST_SNAPSHOT_ID);

});


function runAnalysisModule(moduleId) {

  return ({ snapshot }) => runAnalysis(snapshot, { modules: [moduleId] }).modules[moduleId];

}


test('Usable M3 governance findings become governance actions', () => {

  const snapshot = withPersistence(createSnapshot());

  const governance = ({ snapshotId }) => createModuleResult({
    module: 'M3',
    snapshotId,
    status: 'completed',
    findings: [
      {
        id: 'm3:review:mobile',
        title: 'Mobile team review missing',
        severity: 'high',
        recommendation: 'Get a recorded review from the Mobile team',
        evidenceRefs: ['m3:evidence:policy']
      },
      {
        id: 'm3:runbook',
        title: 'Runbook updated',
        severity: 'medium',
        status: 'satisfied',
        evidenceRefs: []
      }
    ],
    data: {
      obligations: [
        { id: 'm3:obligation:qa', title: 'QA sign-off', status: 'open', severity: 'medium' }
      ]
    }
  });

  const { result } = m4For(snapshot, {
    analyzers: {
      M1: runAnalysisModule('M1'),
      M2: runAnalysisModule('M2'),
      M3: governance,
      M4: analyzeRemediation
    }
  });

  assert.equal(result.data.inputs.M3.used, true);

  assert.ok(!result.limitations.some(item => item.code === 'GOVERNANCE_UNAVAILABLE'));

  const governanceRisks = result.data.risks.filter(risk => risk.source === 'M3');

  assert.deepEqual(
    governanceRisks.map(risk => risk.sourceFindingId).sort(),
    ['m3:obligation:qa', 'm3:review:mobile']
  );

  const review = result.data.actions.find(item => item.id === 'M4:action:governance:m3-review-mobile');

  assert.ok(review);

  assert.equal(review.type, 'governance');

  assert.equal(review.title, 'Get a recorded review from the Mobile team');

});


// ---------------------------------------------------------------------
// Blast radius driven plan
// ---------------------------------------------------------------------

test('Unresolved direct blockers are release-blocking actions owned by their assignee', () => {

  const { result } = blast();

  const cl2 = action(result, 'M4:action:resolve-blocker:CL-2');

  const cl5 = action(result, 'M4:action:resolve-blocker:CL-5');

  for (const item of [cl2, cl5]) {
    assert.equal(item.priority.level, 'P1');
    assert.equal(item.priority.releaseBlocking, true);
    assert.equal(item.owner.displayName, 'Dev Two');
    assert.match(item.owner.basis, /Assignee of CL-/);
  }

  // CL-2 is in progress in Jira, so the action is under way.
  assert.equal(cl2.status, 'in-progress');

  assert.equal(cl5.status, 'proposed');

  assert.deepEqual(result.data.actions.slice(0, 2).map(item => item.id).sort(), [
    'M4:action:resolve-blocker:CL-2',
    'M4:action:resolve-blocker:CL-5'
  ]);

});


test('Transitive blockers, dependents, services and documents get specific actions', () => {

  const { result } = blast();

  const cl7 = action(result, 'M4:action:resolve-blocker:CL-7');

  assert.match(cl7.title, /CL-7 finishes in time \(it blocks CL-2\)/);

  assert.notEqual(cl7.priority.level, 'P1');

  const cl6 = action(result, 'M4:action:coordinate:CL-6');

  assert.equal(cl6.type, 'coordination');

  assert.equal(cl6.stakeholders[0].displayName, 'Dev Two');

  assert.ok(action(result, 'M4:action:confirm-service:ari:cloud:graph::service/bbbb'));

  assert.ok(action(result, 'M4:action:confirm-service:ari:cloud:graph::service/cccc'));

  const documentation = action(result, 'M4:action:documentation:500');

  assert.match(documentation.title, /Payment recovery runbook/);

  assert.equal(documentation.priority.level, 'P3');

});


test('High impact adds staged rollout, rollback and monitoring, ranked below fixes', () => {

  const { result } = blast();

  const staged = action(result, 'M4:action:rollout:staged');

  const rollback = action(result, 'M4:action:rollout:rollback');

  const monitoring = action(result, 'M4:action:monitoring:services');

  assert.ok(staged && rollback && monitoring);

  assert.match(monitoring.title, /Payment Gateway/);

  for (const item of [staged, rollback, monitoring]) {
    assert.equal(item.basis, 'containment');
    assert.ok(item.priority.reasons.includes('Limits impact but does not remove the cause'));
    assert.notEqual(item.priority.level, 'P1');
  }

  // The inferred tier-1 service is covered by containment, not by a
  // generic "review" fallback.
  assert.ok(!result.data.actions.some(item => item.id.startsWith('M4:action:review:')));

});


test('Every risk is mitigated by at least one action', () => {

  for (const { result } of [blast(), history(), m4For(withPersistence(platSnapshot()))]) {

    assert.ok(result.data.risks.length > 0);

    for (const risk of result.data.risks) {
      assert.ok(risk.actionIds.length > 0, risk.id);
      for (const actionId of risk.actionIds) {
        assert.ok(action(result, actionId), actionId);
      }
    }

  }

});


test('Without shared failure mechanisms no fix strategy is offered, only containment', () => {

  const { result } = blast();

  const byId = Object.fromEntries(result.data.strategies.map(item => [item.id, item]));

  for (const id of ['proven-fix', 'adapted-fix', 'new-safeguards']) {
    assert.equal(byId[id].available, false, id);
    assert.match(byId[id].unavailableReason, /no failure mechanism/);
  }

  assert.equal(byId.containment.available, true);

  assert.equal(result.data.recommendedStrategyId, 'containment');

});


// ---------------------------------------------------------------------
// History driven plan
// ---------------------------------------------------------------------

test('Recommends reusing the proven fix from PAY-11 and explains the comparison', () => {

  const { result } = history();

  assert.equal(result.data.recommendedStrategyId, 'proven-fix');

  const strategies = Object.fromEntries(result.data.strategies.map(item => [item.id, item]));

  const proven = strategies['proven-fix'];

  assert.equal(proven.recommended, true);

  assert.equal(proven.rank, 1);

  assert.deepEqual(proven.historicalBasis, ['PAY-11']);

  assert.ok(proven.mechanismPlan.every(item => item.approach === 'reuse' && item.reference === 'PAY-11'));

  assert.equal(strategies['adapted-fix'].available, false);

  const safeguards = strategies['new-safeguards'];

  assert.equal(safeguards.available, true);

  assert.ok(safeguards.score < proven.score);

  assert.equal(safeguards.rank, 2);

  // Containment is recommended alongside, never ranked against fixes.
  assert.equal(strategies.containment.kind, 'complement');

  assert.equal(strategies.containment.rank, null);

  assert.match(result.data.strategyRationale, /Reuse the proven fix from PAY-11 scores highest/);

  assert.match(result.summary.headline, /reuse the proven fix from PAY-11/);

});


test('Ranks previous fixes and flags approaches that did not hold', () => {

  const { result } = history();

  const fixes = result.data.historicalFixes;

  assert.equal(fixes[0].key, 'PAY-11');

  assert.equal(fixes[0].verdict, 'recommended');

  assert.equal(fixes[0].verificationLevel, 'merged-implementation');

  const ops1 = fixes.find(fix => fix.key === 'OPS-1');

  assert.equal(ops1.verdict, 'avoid');

  assert.ok(ops1.compatibility < fixes[0].compatibility);

  assert.deepEqual(result.data.approachesToAvoid.map(item => item.key), ['OPS-1']);

  for (const fix of fixes) {
    assert.ok(fix.compatibility >= 0 && fix.compatibility <= 1);
  }

});


test('Turns prevention checks into tests and tracks connected work', () => {

  const { result } = history();

  const retry = action(result, 'M4:action:test:retry');

  assert.equal(retry.type, 'test');

  assert.equal(retry.status, 'in-progress');

  assert.deepEqual(retry.trackedBy.map(item => item.key), ['PAY-13']);

  const idempotency = action(result, 'M4:action:test:duplicate-processing');

  assert.equal(idempotency.title, 'Idempotency regression test');

  assert.equal(idempotency.priority.level, 'P1');

  assert.match(idempotency.completionCriteria, /runs against .+ and passes\./);

});


test('Plans a root-cause review for a fix that did not hold and quotes lessons', () => {

  const { result } = history();

  const review = action(result, 'M4:action:root-cause-review:OPS-2');

  assert.ok(review);

  assert.deepEqual(review.historicalBasis, ['OPS-1', 'OPS-2']);

  const lessons = result.data.actions.filter(item => item.type === 'lesson');

  assert.ok(lessons.length > 0);

  assert.ok(lessons.every(item => item.quotedLesson && item.title.includes(item.quotedLesson.slice(0, 20))));

  assert.ok(lessons.length <= 3);

});


test('Reuse action carries the merged implementation of the referenced fix', () => {

  const { result } = history();

  const reuse = action(result, 'M4:action:reuse-fix:PAY-11');

  assert.equal(reuse.type, 'fix-reuse');

  assert.ok(reuse.steps.some(step => step.includes('Add idempotency keys')));

  assert.ok(reuse.compatibility > 0.7);

});


test('Summary counts agree with the actions and risks', () => {

  for (const { result } of [blast(), history()]) {

    const { summary, data } = result;

    const open = data.actions.filter(item => item.status !== 'done');

    assert.equal(summary.actionsTotal, data.actions.length);

    assert.equal(summary.openActions, open.length);

    assert.equal(summary.actionsByPriority.P1, open.filter(item => item.priority.level === 'P1').length);

    assert.equal(summary.releaseBlockingActions, summary.actionsByPriority.P1);

    assert.equal(
      summary.unaddressedRisks + summary.inProgressRisks + summary.addressedRisks,
      data.risks.length
    );

    assert.deepEqual(summary.topActions, open.slice(0, 3).map(item => item.title));

    assert.equal(summary.planId, data.mitigationPlan.id);

  }

});


test('Actions are ranked by release phase, then priority level, then score', () => {

  const order = { P1: 0, P2: 1, P3: 2, done: 3 };

  const phase = { 'before-release': 0, 'during-release': 1, 'after-release': 2 };

  const stage = item => item.priority.level === 'done' ? 3 : phase[item.phase];

  for (const { result } of [blast(), history()]) {

    const actions = result.data.actions;

    actions.forEach((item, index) => assert.equal(item.rank, index + 1));

    for (let index = 1; index < actions.length; index++) {
      const previous = actions[index - 1];
      const current = actions[index];
      assert.ok(
        stage(previous) < stage(current) ||
        (stage(previous) === stage(current) && (
          order[previous.priority.level] < order[current.priority.level] ||
          (order[previous.priority.level] === order[current.priority.level] &&
            previous.priority.score >= current.priority.score)
        ))
      );
    }

  }

});


// ---------------------------------------------------------------------
// Plan, findings, evidence and overlay
// ---------------------------------------------------------------------

test('Drafts a plan that needs human approval and has a stable identifier', () => {

  const first = history().result.data.mitigationPlan;

  const second = history().result.data.mitigationPlan;

  assert.equal(first.status, 'draft');

  assert.equal(first.requiresHumanApproval, true);

  assert.match(first.approvalNote, /does not approve plans or change Jira/);

  assert.equal(first.id, second.id);

  assert.match(first.id, /^M4:plan:[0-9a-f]{16}$/);

  const phaseIds = first.phases.map(phase => phase.id);

  assert.deepEqual(phaseIds, ['before-release', 'during-release', 'after-release']);

  const during = first.phases.find(phase => phase.id === 'during-release');

  assert.ok(during.actionIds.includes('M4:action:rollout:staged'));

  assert.equal(first.steps.length, first.totals.actions);

});


test('Findings are the prioritised recommendations with valid severities', () => {

  const { result } = history();

  assert.equal(result.findings[0].id, 'M4:strategy');

  assert.equal(result.findings[0].category, 'remediation-strategy');

  const recommendations = result.findings.filter(item => item.category === 'mitigation-recommendation');

  assert.ok(recommendations.length > 0);

  for (const finding of recommendations) {
    const source = action(result, finding.actionId);
    assert.ok(source);
    assert.equal(finding.title, source.title);
    assert.equal(finding.severity, source.priority.level === 'P1' ? 'high' : source.priority.level === 'P2' ? 'medium' : 'low');
    assert.ok(finding.evidenceRefs[0].startsWith('M4:evidence:rationale:'));
  }

  assert.equal(new Set(result.findings.map(item => item.id)).size, result.findings.length);

});


test('Every recommendation has a rationale and cited upstream evidence is included', () => {

  const { result } = blast();

  const evidenceIds = new Set(result.evidence.map(item => item.id));

  for (const finding of result.findings.filter(item => item.category === 'mitigation-recommendation')) {
    assert.ok(evidenceIds.has(finding.evidenceRefs[0]), finding.evidenceRefs[0]);
  }

  const copied = result.evidence.filter(item => item.origin === 'M1');

  assert.ok(copied.length > 0);

  assert.ok(copied.some(item => item.id === 'evidence:jira-link:1002'));

});


test('The graph overlay maps risky entities to their mitigation actions', () => {

  const snapshot = buildFixtureSnapshot();

  const { result } = m4For(snapshot);

  const nodeIds = new Set(snapshot.graph.nodes.map(node => node.id));

  const overlay = result.graphOverlay;

  assert.ok(overlay.highlightedNodeIds.includes('issue:CL-1'));

  for (const id of overlay.highlightedNodeIds) assert.ok(nodeIds.has(id), id);

  const highlighted = new Set(overlay.highlightedNodeIds);

  const edges = new Map(snapshot.graph.edges.map(edge => [edge.id, edge]));

  for (const id of overlay.highlightedEdgeIds) {
    const edge = edges.get(id);
    assert.ok(edge && highlighted.has(edge.source) && highlighted.has(edge.target));
  }

  const cl2 = overlay.annotations.find(item => item.nodeId === 'issue:CL-2');

  assert.equal(cl2.kind, 'mitigation');

  assert.ok(cl2.actionIds.includes('M4:action:resolve-blocker:CL-2'));

  assert.match(cl2.label, /^\d+ risks? · \d+ actions?$/);

  const root = overlay.annotations.find(item => item.nodeId === 'issue:CL-1');

  assert.equal(root.kind, 'mitigation-plan');

});


// ---------------------------------------------------------------------
// Coverage and prioritisation rules
// ---------------------------------------------------------------------

test('Work already completed marks the action done and the risk addressed', () => {

  const snapshot = withPersistence(createSnapshot());

  const m2 = runAnalysis(snapshot, { modules: ['M2'] }).modules.M2;

  // Pretend the retry test is already implemented by completed work.
  const check = m2.data.preventionChecks.find(item => item.mechanism === 'retry');

  check.coverage = {
    status: 'implemented',
    workItems: [{ key: 'PAY-13', summary: 'Add payment retry regression tests', status: 'Done' }]
  };

  const { result } = m4For(snapshot, { precomputed: { M2: m2 } });

  const retry = action(result, 'M4:action:test:retry');

  assert.equal(retry.status, 'done');

  assert.equal(retry.priority.level, 'done');

  assert.equal(retry.priority.releaseBlocking, false);

  const risk = result.data.risks.find(item => item.id === 'M4:risk:recurring:retry');

  assert.equal(risk.status, 'addressed');

  assert.ok(!result.findings.some(item => item.actionId === retry.id));

  assert.equal(result.summary.actionsByPriority.done, 1);

  assert.equal(result.data.actions.at(-1).id, retry.id);

});


test('An action mitigating a critical risk is always release-blocking', () => {

  const actions = prioritizeActions(
    [{
      id: 'a',
      type: 'investigation',
      title: 'Check it',
      mitigates: ['r'],
      historicalBasis: [],
      effort: 'high',
      status: 'proposed'
    }],
    [{ id: 'r', severity: 'critical' }]
  );

  assert.equal(actions[0].priority.level, 'P1');

  const low = prioritizeActions(
    [{ id: 'b', type: 'investigation', title: 'Look', mitigates: ['r'], historicalBasis: [], effort: 'low', status: 'proposed' }],
    [{ id: 'r', severity: 'low' }]
  );

  assert.equal(low[0].priority.level, 'P3');

  const unknown = prioritizeActions(
    [{ id: 'c', type: 'evidence-gap', title: 'Gap', mitigates: ['r'], historicalBasis: [], effort: 'low', status: 'proposed' }],
    [{ id: 'r', severity: 'unknown' }]
  );

  // Missing evidence is never treated as low risk.
  assert.equal(unknown[0].priority.level, 'P2');

});


test('Risk coverage distinguishes addressed, in-progress and unaddressed', () => {

  const risks = assessRiskCoverage(
    [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }],
    [
      { id: 'a', mitigates: ['r1'], status: 'done' },
      { id: 'b', mitigates: ['r2'], status: 'in-progress' },
      { id: 'c', mitigates: ['r3', 'r1'], status: 'proposed' }
    ]
  );

  assert.deepEqual(risks.map(risk => risk.status), ['addressed', 'in-progress', 'unaddressed']);

  assert.deepEqual(risks[0].actionIds, ['a', 'c']);

});


// ---------------------------------------------------------------------
// Strategy comparison on synthetic history
// ---------------------------------------------------------------------

function syntheticM2(strategy, matches = []) {

  return {
    module: 'M2',
    status: 'completed',
    summary: {},
    data: {
      preventionChecks: [],
      rootCausePatterns: [],
      historicalMatches: matches,
      resolutionStrategy: strategy
    }
  };

}


test('Adapt mode combines fixes per mechanism and designs safeguards for the rest', () => {

  const m2 = syntheticM2(
    {
      mode: 'adapt',
      references: [
        { key: 'A-1', coveredMechanisms: ['retry'], relevanceScore: 0.6, fixStatement: 'Capped retries at three attempts.' },
        { key: 'B-2', coveredMechanisms: ['timeout'], relevanceScore: 0.5 }
      ],
      uncoveredMechanisms: ['duplicate-processing'],
      excludedCandidates: [],
      cautions: []
    },
    [
      { key: 'A-1', recordClass: 'HISTORICAL', fixEffectiveness: 'effective', mechanisms: ['retry'], relevanceScore: 0.6, verification: { mergedImplementation: true }, dimensions: { technology: 1 } },
      { key: 'B-2', recordClass: 'HISTORICAL', fixEffectiveness: 'effective', mechanisms: ['timeout'], relevanceScore: 0.5, fixStatement: 'Added a timeout.', dimensions: { technology: 0.5 } }
    ]
  );

  const historical = evaluateHistoricalFixes(m2);

  assert.deepEqual(historical.targetMechanisms, ['retry', 'timeout', 'duplicate-processing']);

  const comparison = compareStrategies({
    m2,
    actions: [],
    historical,
    change: { key: 'X-1' }
  });

  const adapted = comparison.strategies.find(item => item.id === 'adapted-fix');

  assert.equal(adapted.available, true);

  assert.deepEqual(
    adapted.mechanismPlan.map(item => [item.mechanism, item.approach, item.reference]),
    [
      ['retry', 'reuse', 'A-1'],
      ['timeout', 'reuse', 'B-2'],
      ['duplicate-processing', 'safeguard', null]
    ]
  );

  assert.deepEqual(adapted.needsNewSafeguards, ['duplicate-processing']);

  assert.equal(comparison.strategies.find(item => item.id === 'proven-fix').available, false);

  assert.equal(comparison.recommendedStrategyId, 'adapted-fix');

  assert.equal(comparison.strategies.find(item => item.id === 'containment').available, false);

});


test('Generate mode with known mechanisms recommends new safeguards', () => {

  const m2 = syntheticM2({
    mode: 'generate',
    rationale: 'No effective, compatible previous fix with recorded details was found.',
    references: [],
    uncoveredMechanisms: ['concurrency'],
    excludedCandidates: [],
    cautions: []
  });

  const comparison = compareStrategies({
    m2,
    actions: [],
    historical: evaluateHistoricalFixes(m2),
    change: { key: 'X-1' }
  });

  assert.equal(comparison.recommendedStrategyId, 'new-safeguards');

  const proven = comparison.strategies.find(item => item.id === 'proven-fix');

  assert.equal(proven.available, false);

  assert.match(proven.unavailableReason, /No effective, compatible previous fix/);

});


test('The safeguard playbook covers every failure mechanism M2 can detect', () => {

  for (const mechanism of Object.keys(FAILURE_MECHANISMS)) {
    const entry = SAFEGUARD_PLAYBOOK[mechanism];
    assert.ok(entry, mechanism);
    assert.ok(entry.title && entry.steps.length >= 2 && entry.verification, mechanism);
  }

});


// ---------------------------------------------------------------------
// Input validation and determinism
// ---------------------------------------------------------------------

test('Fails clearly when required inputs are missing or mismatched', () => {

  const snapshot = withPersistence(createSnapshot());

  const missing = analyzeRemediation({ snapshot, snapshotId: TEST_SNAPSHOT_ID, dependencies: {} });

  assert.equal(missing.status, 'failed');

  assert.equal(missing.limitations[0].code, 'REQUIRED_INPUT_UNAVAILABLE');

  assert.equal(validateModuleResult(missing).valid, true);

  const analysis = runAnalysis(snapshot, { modules: ['M1', 'M2'] });

  const mismatched = analyzeRemediation({
    snapshot,
    snapshotId: '00000000-0000-4000-8000-000000000000',
    dependencies: { M1: analysis.modules.M1, M2: analysis.modules.M2 }
  });

  assert.equal(mismatched.status, 'failed');

  assert.equal(mismatched.limitations[0].code, 'INPUT_SNAPSHOT_MISMATCH');

  assert.throws(() => analyzeRemediation({ snapshot, snapshotId: '' }), /snapshot ID/);

});


test('The same inputs always produce the same plan', () => {

  const strip = result => JSON.stringify({ ...result, metadata: null });

  const first = history().result;

  const second = history().result;

  assert.equal(strip(first), strip(second));

});


test('Does not modify the snapshot or the upstream results', () => {

  const snapshot = withPersistence(createSnapshot());

  const analysis = runAnalysis(snapshot, { modules: ['M1', 'M2'] });

  const before = JSON.stringify([snapshot, analysis.modules.M1, analysis.modules.M2]);

  analyzeRemediation({
    snapshot,
    snapshotId: TEST_SNAPSHOT_ID,
    dependencies: { M1: analysis.modules.M1, M2: analysis.modules.M2 }
  });

  assert.equal(JSON.stringify([snapshot, analysis.modules.M1, analysis.modules.M2]), before);

});


test('A PLAT-30 style change with one linked bug gets a focused plan', () => {

  const { result } = m4For(withPersistence(platSnapshot()));

  assert.ok(['completed', 'partial'].includes(result.status));

  assert.ok(result.data.actions.length > 0);

  assert.ok(result.data.actions.some(item => item.mitigates.length > 0));

  assert.ok(result.summary.headline.length > 0);

  assert.equal(validateModuleResult(result).valid, true);

});


// ---------------------------------------------------------------------
// Live-demo regressions (single linked past failure whose fix statement
// names a mechanism the change itself does not mention)
// ---------------------------------------------------------------------

function singlePastFailureSnapshot() {

  const snapshot = withPersistence(createSnapshot());

  const context = snapshot.context;

  context.jira.issue.summary = 'Modify payment retry mechanism v2';
  context.jira.issue.description = 'Change the retry backoff used when the payment gateway times out.';

  context.dependencyTraversal.issues = [
    context.dependencyTraversal.issues[0],
    {
      ...context.dependencyTraversal.issues[1],
      summary: 'Duplicate charge after payment retry timeout',
      description:
        'Customers were charged twice when a retry followed a gateway timeout.\n' +
        'Root cause: the retry resent the charge after the gateway timed out.\n' +
        'Fix: added idempotency key to charge requests'
    }
  ];

  context.jiraServiceManagement.incidents = [];
  context.jiraServiceManagement.services = [];
  context.historicalKnowledge.candidates = [];
  context.confluence.documents = [];
  context.developmentContext.pullRequests = [];

  snapshot.graph = {
    rootId: 'issue:PAY-10',
    nodes: snapshot.graph.nodes.filter(node => ['issue:PAY-10', 'issue:PAY-11'].includes(node.id)),
    edges: snapshot.graph.edges.filter(edge => edge.source === 'issue:PAY-10' && edge.target === 'issue:PAY-11')
  };

  return snapshot;

}


test('Each failure mechanism from history is its own risk, so risk and action counts agree', () => {

  const { result } = m4For(singlePastFailureSnapshot());

  const mechanismRisks = result.data.risks.filter(risk => risk.category === 'unverified-safeguard');

  const checks = result.data.targetMechanisms;

  assert.ok(mechanismRisks.length >= 2);

  assert.equal(result.summary.risksIdentified, result.data.risks.length);

  assert.ok(result.summary.risksIdentified > 1);

  // Every mechanism test mitigates its own mechanism risk.
  for (const risk of mechanismRisks) {
    assert.ok(checks.includes(risk.mechanism));
    const test = action(result, `M4:action:test:${risk.mechanism}`);
    assert.ok(test.mitigates.includes(risk.id), risk.id);
  }

});


test('A fix statement naming a mechanism counts as covering it', () => {

  const { result } = m4For(singlePastFailureSnapshot());

  const reuse = action(result, 'M4:action:reuse-fix:PAY-11');

  assert.ok(reuse.mechanisms.includes('duplicate-processing'));

  assert.ok(reuse.mitigates.includes('M4:risk:unverified-safeguard:duplicate-processing'));

  const proven = result.data.strategies.find(item => item.id === 'proven-fix');

  assert.ok(proven.recommended);

  assert.ok(proven.mechanismPlan.every(item => item.approach === 'reuse'));

  assert.ok(!proven.cons.some(con => /safeguard/i.test(con)));

  assert.ok(!result.data.actions.some(item => item.id === 'M4:action:safeguard:duplicate-processing'));

  const fix = result.data.historicalFixes.find(item => item.key === 'PAY-11');

  assert.equal(fix.coverage, 1);

});


test('Rollout actions belong to the rollout phase and say so', () => {

  const { result } = history();

  const rollout = result.data.actions.filter(item => item.type === 'rollout' || item.type === 'monitoring');

  assert.ok(rollout.length > 0);

  for (const item of rollout) {
    assert.equal(item.phase, 'during-release');
    assert.doesNotMatch(item.priority.label, /before release/i);
  }

  const during = result.data.mitigationPlan.phases.find(phase => phase.id === 'during-release');

  for (const item of rollout.filter(entry => entry.status !== 'done')) {
    assert.ok(during.actionIds.includes(item.id));
  }

});


test('Graph badges count only the risks and actions of that node, not release-wide containment', () => {

  const { result } = history();

  for (const annotation of result.graphOverlay.annotations.filter(item => item.kind === 'mitigation')) {
    for (const id of annotation.actionIds) {
      const item = action(result, id);
      assert.notEqual(item.basis, 'containment', `${annotation.nodeId}: ${id}`);
    }
    assert.equal(annotation.riskCount, annotation.riskIds.length);
  }

});


test('Consolidates duplicate downstream risks from M1 and M2', () => {
  const snapshot = withPersistence(platSnapshot());

  const analysis = runAnalysis(snapshot, {
    modules: ['M5']
  });

  const risks = analysis.modules.M4.data.risks.filter(
    risk =>
      risk.issueKey === 'PLAT-33511' &&
      ['dependent', 'downstream'].includes(risk.category)
  );

  assert.equal(risks.length, 1);

  assert.deepEqual(
    [...risks[0].sources].sort(),
    ['M1', 'M2']
  );

  assert.ok(risks[0].evidenceRefs.length > 0);

  const conditions =
    analysis.modules.M5.data.conditions.filter(
      condition => condition.riskId === risks[0].id
    );

  assert.equal(conditions.length, 1);
});
