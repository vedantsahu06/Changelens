/**
 * M3 Change Governance — policy, rules, obligation generation, lifecycle
 * and re-evaluation (pure domain logic, no Forge APIs).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluatePolicies,
  normalizePolicy,
  validatePolicyUpdate,
  generateObligations,
  obligationIdFor,
  isValidObligationId,
  reconcileObligations,
  canTransition,
  evidenceCoverage,
  settleStatus,
  isIndependent,
  availableActions,
  buildGovernanceResult,
  analyzeGovernance,
  STATUS,
  RULES,
  EVIDENCE_STATUS,
  EVIDENCE_TYPES,
  DEFAULT_POLICY
} from '../src/modules/governance/index.js';

import { validateModuleResult } from '../src/shared/contracts/module-result.js';

import { runAnalysis } from '../src/orchestrator/analysis.orchestrator.js';

import { buildFixtureSnapshot } from './fixtures/blast-radius.fixture.mjs';

import {
  NOW,
  PEOPLE,
  governanceSnapshot,
  governanceM1,
  governanceM2
} from './fixtures/governance-inputs.mjs';


const policy = (changes = {}) => {
  const { policy: base } = normalizePolicy(changes);
  return base;
};

function evaluate({ snapshot = governanceSnapshot(), m1 = governanceM1(), m2 = governanceM2(), settings = {}, now = NOW } = {}) {
  return evaluatePolicies({ snapshot, m1, m2, policy: policy(settings), now });
}

const byRule = (evaluation, rule) => evaluation.requirements.filter(item => item.ruleKey === rule);

const codes = evaluation => evaluation.limitations.map(item => item.code);


// ---------------------------------------------------------------------
// Policy configuration
// ---------------------------------------------------------------------

test('Missing policy uses safe defaults with every rule enabled', () => {
  const { policy: effective, source, issues } = normalizePolicy(null);

  assert.equal(source, 'default');
  assert.deepEqual(issues, []);
  assert.ok(Object.values(effective.enabledRules).every(Boolean));
  assert.ok(!effective.waivableSeverities.includes('critical'));
  assert.equal(effective.requireIndependentVerification, true);
});

test('Malformed or invalid policy values fall back to defaults and are reported', () => {
  assert.equal(normalizePolicy('nonsense').source, 'default');
  assert.equal(normalizePolicy('nonsense').issues.length, 1);

  const { policy: effective, issues } = normalizePolicy({
    staleDocumentDays: -5,
    severityThresholds: { STALE_DOCUMENTATION: 'catastrophic' },
    enabledRules: { CROSS_TEAM_REVIEW: 'no' }
  });

  assert.equal(effective.staleDocumentDays, DEFAULT_POLICY.staleDocumentDays);
  assert.equal(effective.severityThresholds.STALE_DOCUMENTATION, 'low');
  // Only an explicit false disables a rule.
  assert.equal(effective.enabledRules.CROSS_TEAM_REVIEW, true);
  assert.ok(issues.length >= 3);
});

test('A project policy can disable a rule and change thresholds', () => {
  const evaluation = evaluate({
    settings: {
      enabledRules: { CROSS_TEAM_REVIEW: false },
      staleDocumentDays: 1000
    }
  });

  assert.equal(byRule(evaluation, RULES.CROSS_TEAM_REVIEW).length, 0);
  assert.equal(evaluation.rules.CROSS_TEAM_REVIEW.status, 'disabled-by-policy');

  // The runbook is 516 days old, under the new 1000-day limit.
  const documents = byRule(evaluation, RULES.STALE_DOCUMENTATION).map(item => item.facts.documentId);
  assert.ok(!documents.includes('100'));
});

test('Policy updates are validated strictly', () => {
  assert.equal(validatePolicyUpdate(null).valid, false);
  assert.equal(validatePolicyUpdate({ unknownSetting: true }).valid, false);
  assert.equal(validatePolicyUpdate({ staleDocumentDays: 'soon' }).valid, false);

  const accepted = validatePolicyUpdate({ staleDocumentDays: 90, requireCrossTeamReview: false });

  assert.equal(accepted.valid, true);
  assert.deepEqual(accepted.value, { staleDocumentDays: 90, requireCrossTeamReview: false });
});


// ---------------------------------------------------------------------
// RULE 4 — Unresolved dependency
// ---------------------------------------------------------------------

test('Unresolved blockers create dependency obligations; resolved ones do not', () => {
  const evaluation = evaluate();
  const dependencies = byRule(evaluation, RULES.UNRESOLVED_DEPENDENCY);

  assert.deepEqual(dependencies.map(item => item.facts.dependencyKey).sort(), ['DEP-1', 'DEP-3']);

  const direct = dependencies.find(item => item.facts.dependencyKey === 'DEP-1');

  assert.equal(direct.severity, 'high');
  assert.equal(direct.basis, 'observed');
  assert.equal(direct.suggestedOwner.accountId, PEOPLE.dependencyOwner.accountId);
  assert.deepEqual(direct.sourceFindingIds, ['m1:prerequisite:DEP-1']);
  assert.deepEqual(direct.requiredEvidence[0].acceptedTypes, [EVIDENCE_TYPES.JIRA_ISSUE_STATUS]);

  assert.equal(evaluation.observations.dependencyStates['DEP-2'].state, 'resolved');
});

test('Transitive dependencies follow the policy', () => {
  const evaluation = evaluate({ settings: { includeTransitiveDependencies: false } });

  assert.deepEqual(
    byRule(evaluation, RULES.UNRESOLVED_DEPENDENCY).map(item => item.facts.dependencyKey),
    ['DEP-1']
  );
});

test('A dependency in an unknown state is reported with unknown severity', () => {
  const m1 = governanceM1();
  m1.data.blockers[0] = { ...m1.data.blockers[0], state: 'unknown', status: null, statusCategory: null };

  const dependency = byRule(evaluate({ m1 }), RULES.UNRESOLVED_DEPENDENCY)
    .find(item => item.facts.dependencyKey === 'DEP-1');

  assert.equal(dependency.severity, 'unknown');
  assert.equal(dependency.basis, 'unknown');
});


// ---------------------------------------------------------------------
// RULE 1 — Prior historical incident
// ---------------------------------------------------------------------

test('Historical incidents create prevention-check obligations from M2', () => {
  const history = byRule(evaluate(), RULES.PRIOR_HISTORICAL_INCIDENT);

  const retry = history.find(item => item.facts.mechanism === 'retry');

  assert.ok(retry);
  assert.equal(retry.severity, 'high');
  assert.equal(retry.basis, 'historical-match');
  assert.deepEqual(retry.facts.historicalRecordKeys, ['OPS-1']);
  assert.match(retry.description, /not proof/);
});

test('Downstream records never count as past incidents', () => {
  const history = byRule(evaluate(), RULES.PRIOR_HISTORICAL_INCIDENT);

  assert.ok(!history.some(item => item.facts.mechanism === 'timeout'));
  assert.ok(!history.some(item => item.sourceFindingIds.includes('M2:finding:ops-5')));
});

test('Past incidents without a prevention check ask to confirm the fix; low severity is below the threshold', () => {
  const history = byRule(evaluate(), RULES.PRIOR_HISTORICAL_INCIDENT);

  assert.ok(history.some(item => item.sourceFindingIds.includes('M2:finding:ops-9')));
  assert.ok(!history.some(item => item.sourceFindingIds.includes('M2:finding:ops-11')));

  const lowered = byRule(
    evaluate({ settings: { severityThresholds: { PRIOR_HISTORICAL_INCIDENT: 'low' } } }),
    RULES.PRIOR_HISTORICAL_INCIDENT
  );

  assert.ok(lowered.some(item => item.sourceFindingIds.includes('M2:finding:ops-11')));
});

test('Missing incident memory is a limitation, not an empty pass', () => {
  const evaluation = evaluate({ m2: null });

  assert.equal(byRule(evaluation, RULES.PRIOR_HISTORICAL_INCIDENT).length, 0);
  assert.ok(codes(evaluation).includes('INCIDENT_MEMORY_UNAVAILABLE'));
  assert.equal(evaluation.rules.PRIOR_HISTORICAL_INCIDENT.status, 'not-evaluated');
});


// ---------------------------------------------------------------------
// RULE 3 — Cross-team review
// ---------------------------------------------------------------------

test('Services owned by another team require that team to review', () => {
  const evaluation = evaluate();
  const reviews = byRule(evaluation, RULES.CROSS_TEAM_REVIEW);

  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].facts.reviewingTeam.name, 'Payments Team');
  assert.deepEqual(reviews[0].facts.services, ['Payments']);
  assert.equal(reviews[0].severity, 'high');
  assert.deepEqual(reviews[0].facts.suggestedReviewers.map(item => item.accountId), [PEOPLE.approver.accountId]);
  assert.deepEqual(reviews[0].requiredEvidence[0].acceptedTypes, [EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT]);

  // Unknown service owners are reported, never guessed.
  assert.ok(codes(evaluation).includes('SERVICE_OWNER_UNKNOWN'));
});

test('Own-team services and potential associations do not require review', () => {
  const reviews = byRule(evaluate(), RULES.CROSS_TEAM_REVIEW);

  assert.ok(!reviews.some(item => item.facts.services.includes('Ledger')));
  assert.ok(!reviews.some(item => item.facts.services.includes('Reporting')));
});

test('Discovering another team does not make review mandatory when policy says so', () => {
  assert.equal(
    byRule(evaluate({ settings: { requireCrossTeamReview: false } }), RULES.CROSS_TEAM_REVIEW).length,
    0
  );
});

test('An unknown owning team gives unknown severity and a limitation', () => {
  const snapshot = governanceSnapshot();
  snapshot.context.teamworkGraph = { status: 'unavailable' };

  const evaluation = evaluate({ snapshot });
  const reviews = byRule(evaluation, RULES.CROSS_TEAM_REVIEW);

  assert.ok(reviews.length >= 1);
  assert.ok(reviews.every(item => item.severity === 'unknown' && item.basis === 'unknown'));
  assert.ok(codes(evaluation).includes('OWNING_TEAM_UNKNOWN'));
});


// ---------------------------------------------------------------------
// RULE 2 — Stale documentation
// ---------------------------------------------------------------------

test('Only stale, linked, operational documents need review', () => {
  const evaluation = evaluate();
  const documents = byRule(evaluation, RULES.STALE_DOCUMENTATION);

  const ids = documents.map(item => item.facts.documentId).sort();

  // 100 stale runbook, 104 unknown age. Not 101 (current), 102 (not
  // operational) or 103 (not linked).
  assert.deepEqual(ids, ['100', '104']);

  const runbook = documents.find(item => item.facts.documentId === '100');

  assert.equal(runbook.severity, 'medium');
  assert.equal(runbook.basis, 'observed');
  assert.ok(runbook.facts.ageDays > 180);

  const unknown = documents.find(item => item.facts.documentId === '104');

  assert.equal(unknown.severity, 'unknown');
  assert.equal(unknown.basis, 'unknown');
});

test('Unknown document age can be excluded by policy', () => {
  const ids = byRule(
    evaluate({ settings: { reviewDocumentsWithUnknownAge: false } }),
    RULES.STALE_DOCUMENTATION
  ).map(item => item.facts.documentId);

  assert.deepEqual(ids, ['100']);
});

test('Unavailable Confluence is a limitation', () => {
  const snapshot = governanceSnapshot();
  snapshot.context.confluence = { status: 'failed', documents: [] };

  const evaluation = evaluate({ snapshot });

  assert.equal(byRule(evaluation, RULES.STALE_DOCUMENTATION).length, 0);
  assert.ok(codes(evaluation).includes('DOCUMENTATION_UNAVAILABLE'));
});


// ---------------------------------------------------------------------
// RULE 5 — Missing validation evidence
// ---------------------------------------------------------------------

test('Code changes require test evidence by policy', () => {
  const [validation] = byRule(evaluate(), RULES.MISSING_VALIDATION_EVIDENCE);

  assert.equal(validation.basis, 'policy');
  assert.equal(validation.severity, 'medium');
  assert.equal(validation.facts.validationId, 'code-change-tests');
});

test('No code change: no validation obligation; unreadable code: a limitation', () => {
  const m1 = governanceM1();
  m1.data.footprint.pullRequests = [];

  assert.equal(byRule(evaluate({ m1 }), RULES.MISSING_VALIDATION_EVIDENCE).length, 0);

  const snapshot = governanceSnapshot();
  snapshot.context.developmentContext = { status: 'unavailable' };

  const evaluation = evaluate({ m1, snapshot });

  assert.equal(byRule(evaluation, RULES.MISSING_VALIDATION_EVIDENCE).length, 0);
  assert.ok(codes(evaluation).includes('DEVELOPMENT_CONTEXT_UNAVAILABLE'));
});

test('Missing blast radius disables M1-based rules with a limitation', () => {
  const evaluation = evaluate({ m1: { status: 'failed' } });

  assert.ok(codes(evaluation).includes('BLAST_RADIUS_UNAVAILABLE'));
  assert.equal(byRule(evaluation, RULES.UNRESOLVED_DEPENDENCY).length, 0);
  assert.equal(byRule(evaluation, RULES.CROSS_TEAM_REVIEW).length, 0);
});


// ---------------------------------------------------------------------
// Obligation generation
// ---------------------------------------------------------------------

test('Obligation IDs are stable, valid and distinct', () => {
  const first = generateObligations(evaluate().requirements, { now: NOW });
  const second = generateObligations(evaluate().requirements, { now: '2026-06-02T00:00:00.000Z' });

  assert.deepEqual(first.map(item => item.id).sort(), second.map(item => item.id).sort());
  assert.equal(new Set(first.map(item => item.id)).size, first.length);
  assert.ok(first.every(item => isValidObligationId(item.id)));

  assert.notEqual(
    obligationIdFor('UNRESOLVED_DEPENDENCY:issue:A-1'),
    obligationIdFor('UNRESOLVED_DEPENDENCY:issue:A_1')
  );

  assert.equal(isValidObligationId('m3:x'), false);
  assert.equal(isValidObligationId('../../etc'), false);
});

test('New obligations are REQUIRED with owner, evidence requirements and history', () => {
  const obligations = generateObligations(evaluate().requirements, { now: NOW });

  for (const obligation of obligations) {
    assert.equal(obligation.status, STATUS.REQUIRED);
    assert.ok(obligation.title && obligation.description);
    assert.ok(obligation.requiredEvidence.length > 0);
    assert.ok(obligation.completionCriteria.length > 0);
    assert.deepEqual(obligation.evidence, []);
    assert.equal(obligation.waiver, null);
    assert.equal(obligation.activity[0].action, 'generated');
  }

  const dependency = obligations.find(item => item.facts.dependencyKey === 'DEP-1');
  assert.equal(dependency.owner.accountId, PEOPLE.dependencyOwner.accountId);
  assert.equal(dependency.owner.assignmentStatus, 'derived');
});


// ---------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------

function obligationWith(fields = {}) {
  const [obligation] = generateObligations(
    byRule(evaluate(), RULES.MISSING_VALIDATION_EVIDENCE),
    { now: NOW }
  );

  return { ...obligation, ...fields };
}

function evidence(fields = {}) {
  return {
    id: `ev-${Math.random().toString(16).slice(2)}`,
    type: EVIDENCE_TYPES.TEST_EXECUTION,
    sourceReference: 'https://ci.example.com/run/1',
    verificationStatus: EVIDENCE_STATUS.SUBMITTED,
    submittedBy: 'acc-submitter',
    ...fields
  };
}

test('Only allowed user transitions are possible', () => {
  assert.equal(canTransition(STATUS.REQUIRED, STATUS.IN_PROGRESS), true);
  assert.equal(canTransition(STATUS.IN_PROGRESS, STATUS.PENDING_VERIFICATION), true);
  assert.equal(canTransition(STATUS.REQUIRED, STATUS.VERIFIED), false);
  assert.equal(canTransition(STATUS.REQUIRED, STATUS.WAIVED), false);
  assert.equal(canTransition(STATUS.VERIFIED, STATUS.REQUIRED), false);
  assert.equal(canTransition(STATUS.WAIVED, STATUS.IN_PROGRESS), false);
});

test('Submitted, unknown or inaccessible evidence never verifies an obligation', () => {
  for (const verificationStatus of [
    EVIDENCE_STATUS.SUBMITTED,
    EVIDENCE_STATUS.UNKNOWN,
    EVIDENCE_STATUS.INACCESSIBLE,
    EVIDENCE_STATUS.REJECTED,
    EVIDENCE_STATUS.NOT_SATISFIED
  ]) {
    const obligation = obligationWith({ evidence: [evidence({ verificationStatus })] });

    settleStatus(obligation, { actor: 'x', now: NOW });

    assert.notEqual(obligation.status, STATUS.VERIFIED, verificationStatus);
  }
});

test('Verified evidence of an accepted type verifies; of another type it does not', () => {
  const wrongType = obligationWith({
    evidence: [evidence({ type: EVIDENCE_TYPES.CONFLUENCE_PAGE, verificationStatus: EVIDENCE_STATUS.VERIFIED })]
  });

  settleStatus(wrongType, { actor: 'x', now: NOW });
  assert.equal(wrongType.status, STATUS.REQUIRED);

  const accepted = obligationWith({
    status: STATUS.PENDING_VERIFICATION,
    evidence: [evidence({ verificationStatus: EVIDENCE_STATUS.VERIFIED, verifiedBy: 'acc-verifier' })]
  });

  assert.equal(evidenceCoverage(accepted).complete, true);

  settleStatus(accepted, { actor: 'acc-verifier', now: NOW });

  assert.equal(accepted.status, STATUS.VERIFIED);
  assert.equal(accepted.verifiedBy, 'acc-verifier');
});

test('Waived obligations stay waived and are never reported as verified', () => {
  const waived = obligationWith({
    status: STATUS.WAIVED,
    waiver: { authorizedBy: 'acc-admin', reason: 'Accepted for this release window.', timestamp: NOW },
    evidence: [evidence({ verificationStatus: EVIDENCE_STATUS.VERIFIED })]
  });

  settleStatus(waived, { actor: 'x', now: NOW });
  assert.equal(waived.status, STATUS.WAIVED);

  const result = buildGovernanceResult({ snapshotId: 'snap-1', obligations: [waived] });

  assert.equal(result.data.obligations[0].status, 'waived');
  assert.equal(result.summary.verified, 0);
  assert.equal(result.summary.waived, 1);
  assert.equal(result.findings.length, 0);
});

test('Pending verification with nothing to check returns to in progress', () => {
  const obligation = obligationWith({ status: STATUS.PENDING_VERIFICATION, evidence: [] });

  settleStatus(obligation, { actor: 'x', now: NOW });

  assert.equal(obligation.status, STATUS.IN_PROGRESS);
});

test('Independence excludes submitter, owner and change assignee', () => {
  const obligation = obligationWith({ owner: { accountId: 'acc-owner' } });

  assert.equal(isIndependent('acc-sub', { submittedBy: 'acc-sub', obligation }), false);
  assert.equal(isIndependent('acc-owner', { obligation }), false);
  assert.equal(isIndependent('acc-assignee', { obligation, changeAssigneeId: 'acc-assignee' }), false);
  assert.equal(isIndependent('acc-other', { submittedBy: 'acc-sub', obligation, changeAssigneeId: 'acc-assignee' }), true);
  assert.equal(isIndependent(null, {}), false);
});

test('Available actions follow permissions', () => {
  const obligation = obligationWith({ evidence: [evidence()] });

  const viewer = availableActions(obligation, { canBrowse: true }, { actorAccountId: 'acc-v', waivableSeverities: ['medium'] });

  assert.equal(viewer.submitEvidence, false);
  assert.equal(viewer.waive, false);
  assert.equal(viewer.createMitigationTask, false);

  const admin = availableActions(
    obligation,
    { canBrowse: true, canEdit: true, canAdminister: true, canCreateTasks: true },
    { actorAccountId: 'acc-admin', waivableSeverities: ['medium'] }
  );

  assert.equal(admin.submitEvidence, true);
  assert.equal(admin.verifyEvidence, true);
  assert.equal(admin.waive, true);
  assert.equal(admin.createMitigationTask, true);

  // The submitter cannot verify their own evidence.
  const submitter = availableActions(
    obligation,
    { canBrowse: true, canEdit: true },
    { actorAccountId: 'acc-submitter' }
  );

  assert.equal(submitter.verifyEvidence, false);
});


// ---------------------------------------------------------------------
// Re-evaluation (refresh)
// ---------------------------------------------------------------------

function reconcile(existing, options = {}, now = '2026-06-02T00:00:00.000Z') {
  return reconcileObligations(existing, evaluate(options), { now, actor: 'acc-refresher' });
}

test('Refreshing twice creates no duplicates', () => {
  const first = reconcile([]);
  const second = reconcile(first.obligations);

  assert.equal(second.obligations.length, first.obligations.length);
  assert.deepEqual(second.changes.created, []);
  assert.equal(second.changes.updated.length, first.obligations.length);
});

test('Refreshing preserves owners, evidence, acknowledgements, waivers and tasks', () => {
  const { obligations } = reconcile([]);

  const validation = obligations.find(item => item.ruleKey === RULES.MISSING_VALIDATION_EVIDENCE);
  validation.owner = { accountId: 'acc-manual', displayName: 'Manual', assignmentStatus: 'assigned', team: null };
  validation.status = STATUS.IN_PROGRESS;
  validation.evidence.push(evidence({ id: 'ev-keep' }));
  validation.acknowledgements.push({ id: 'ack-keep' });
  validation.mitigationTask = { issueKey: 'CHG-99', linkStatus: 'linked' };

  const documentation = obligations.find(item => item.ruleKey === RULES.STALE_DOCUMENTATION);
  documentation.status = STATUS.WAIVED;
  documentation.waiver = { authorizedBy: 'acc-admin', reason: 'Page retired next sprint.' };

  const refreshed = reconcile(obligations).obligations;

  const keptValidation = refreshed.find(item => item.id === validation.id);
  assert.equal(keptValidation.owner.accountId, 'acc-manual');
  assert.equal(keptValidation.status, STATUS.IN_PROGRESS);
  assert.ok(keptValidation.evidence.some(item => item.id === 'ev-keep'));
  assert.equal(keptValidation.acknowledgements[0].id, 'ack-keep');
  assert.equal(keptValidation.mitigationTask.issueKey, 'CHG-99');

  const keptWaiver = refreshed.find(item => item.id === documentation.id);
  assert.equal(keptWaiver.status, STATUS.WAIVED);
  assert.equal(keptWaiver.waiver.authorizedBy, 'acc-admin');
});

test('A disappeared trigger is kept as no longer detected, not deleted or resolved', () => {
  const { obligations } = reconcile([]);

  const m1 = governanceM1();
  m1.data.footprint.pullRequests = [];

  const result = reconcile(obligations, { m1 });

  const validation = result.obligations.find(item => item.ruleKey === RULES.MISSING_VALIDATION_EVIDENCE);

  assert.equal(result.obligations.length, obligations.length);
  assert.equal(validation.detection.state, 'no-longer-detected');
  assert.equal(validation.status, STATUS.REQUIRED);
  assert.ok(result.changes.noLongerDetected.includes(validation.id));
});

test('A dependency resolved in Jira is verified by system evidence, and reopened if it regresses', () => {
  const { obligations } = reconcile([]);

  const resolvedM1 = governanceM1();
  resolvedM1.data.blockers[0] = { ...resolvedM1.data.blockers[0], state: 'resolved', status: 'Done', statusCategory: 'done' };

  const resolved = reconcile(obligations, { m1: resolvedM1 });
  const dependency = resolved.obligations.find(item => item.facts.dependencyKey === 'DEP-1');

  assert.equal(dependency.status, STATUS.VERIFIED);
  assert.equal(dependency.detection.state, 'active');
  assert.ok(resolved.changes.verified.includes(dependency.id));
  assert.equal(dependency.evidence[0].verificationStatus, EVIDENCE_STATUS.VERIFIED);
  assert.equal(dependency.evidence[0].type, EVIDENCE_TYPES.JIRA_ISSUE_STATUS);

  // Reopened in Jira.
  const reopened = reconcile(resolved.obligations, {}, '2026-06-03T00:00:00.000Z');
  const again = reopened.obligations.find(item => item.id === dependency.id);

  assert.equal(again.status, STATUS.REQUIRED);
  assert.ok(reopened.changes.reopened.includes(dependency.id));
});

test('An unknown dependency state does not change earlier evidence', () => {
  const { obligations } = reconcile([]);

  const unknownM1 = governanceM1();
  unknownM1.data.blockers[0] = { ...unknownM1.data.blockers[0], state: 'unknown' };

  const dependency = reconcile(obligations, { m1: unknownM1 }).obligations
    .find(item => item.facts.dependencyKey === 'DEP-1');

  assert.notEqual(dependency.status, STATUS.VERIFIED);
});

test('A newer page revision is attached for verification, never auto-verified', () => {
  const { obligations } = reconcile([]);

  const snapshot = governanceSnapshot();
  snapshot.context.confluence.documents[0] = {
    ...snapshot.context.confluence.documents[0],
    updatedAt: '2026-06-02T12:00:00.000Z'
  };

  const refreshed = reconcile(obligations, { snapshot }, '2026-06-03T00:00:00.000Z').obligations;
  const runbook = refreshed.find(item => item.facts.documentId === '100');

  const revision = runbook.evidence.find(item => item.id.startsWith('sys-page-revision-100-'));

  assert.ok(revision);
  assert.equal(revision.verificationStatus, EVIDENCE_STATUS.SUBMITTED);
  assert.notEqual(runbook.status, STATUS.VERIFIED);
});


// ---------------------------------------------------------------------
// Module result and orchestrator integration
// ---------------------------------------------------------------------

test('The M3 result follows the shared contract and exposes obligations for M4', () => {
  const result = analyzeGovernance({
    snapshot: governanceSnapshot(),
    snapshotId: 'snap-1',
    dependencies: { M1: governanceM1(), M2: governanceM2() }
  });

  assert.equal(validateModuleResult(result).valid, true);
  assert.equal(result.module, 'M3');
  assert.equal(result.status, 'partial'); // SERVICE_OWNER_UNKNOWN
  assert.equal(result.metadata.stateful, false);
  assert.equal(result.findings.length, result.data.obligations.length);
  assert.ok(result.findings.every(item => Array.isArray(item.evidenceRefs)));
  assert.equal(result.summary.governanceStatus, 'obligations-open');

  // Deterministic for the same snapshot.
  const again = analyzeGovernance({
    snapshot: governanceSnapshot(),
    snapshotId: 'snap-1',
    dependencies: { M1: governanceM1(), M2: governanceM2() }
  });

  assert.deepEqual(again.data.obligations, result.data.obligations);
});

test('M4 turns M3 obligations into governance actions through the orchestrator', () => {
  const analysis = runAnalysis(buildFixtureSnapshot(), { modules: ['M4'] });

  assert.ok(['completed', 'partial'].includes(analysis.modules.M3.status));
  assert.ok(analysis.modules.M3.findings.length > 0);

  const m4 = analysis.modules.M4;

  assert.equal(m4.data.inputs.M3.used, true);
  assert.ok(m4.data.risks.some(risk => risk.source === 'M3'));
});
