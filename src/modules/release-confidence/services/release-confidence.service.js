/**
 * M5 — Release Confidence analysis service.
 *
 * Answers "Are we ready to ship?" with an explainable, evidence-backed
 * readiness verdict built from the consolidated results of M1 (Blast
 * Radius), M2 (Incident Memory), M4 (Remediation Intelligence) and, when
 * available, M3 (Change Governance).
 *
 * Pipeline:
 *
 *   1. Check the inputs (M1, M2, M4 required; M3 optional) and that they
 *      belong to the same snapshot.
 *   2. Build release conditions: one per M4 risk, plus passed checks
 *      (resolved prerequisites, satisfied governance) and governance that
 *      could not be assessed.
 *   3. Classify each condition into a gate (blocker, warning, not
 *      verified, advisory, passed).
 *   4. Score the four readiness dimensions and the overall readiness.
 *   5. Decide the verdict: blocked, conditional, not enough evidence, or
 *      ready for human approval.
 *   6. Build next steps, findings, evidence, the graph overlay, the
 *      decision record and the summary.
 *
 * Like the other analytical modules this service performs no network I/O
 * and never modifies its inputs, so it is deterministic and independently
 * testable. It never approves a release: the decision always belongs to
 * an authorised human.
 */

import { createHash } from 'node:crypto';

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  RELEASE_CONFIDENCE_VERSION,
  RELEASE_CONFIDENCE_RULE_SET,
  DIMENSIONS,
  SEVERITY_WEIGHT,
  PROGRESS_CREDIT,
  GATES,
  GATE_LABELS,
  SEVERITY_ORDER,
  LIMITS
} from '../config/release-confidence.config.js';

import {
  isUsable,
  describeInputs,
  readChange,
  readTargetReleases
} from './module-inputs.service.js';

import {
  buildConditions
} from './condition.service.js';

import {
  scoreDimensions,
  readinessScore,
  countGates,
  decideVerdict
} from './scoring.service.js';

import {
  buildGraphOverlay
} from './graph-overlay.service.js';


export const RELEASE_CONFIDENCE_MODULE_ID = 'M5';


function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


function limitation(code, message, affects = ['all']) {

  return {
    id: `m5:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
    source: 'M5',
    code,
    message,
    affects
  };

}


function sortConditions(conditions) {

  return [...conditions].sort((left, right) =>
    GATES.indexOf(left.gate) - GATES.indexOf(right.gate) ||
    SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity) ||
    left.title.localeCompare(right.title)
  );

}


// ---------------------------------------------------------------------
// Next steps: the open plan actions that clear the most serious
// conditions, in plan order. They are M4's actions, not new advice.
// ---------------------------------------------------------------------

function buildNextSteps(conditions, m4) {

  const actionsById = new Map((m4?.data?.actions || []).map(action => [action.id, action]));

  const steps = new Map();

  for (const gate of ['blocker', 'warning', 'unknown']) {

    for (const condition of conditions.filter(item => item.gate === gate)) {

      const candidates = condition.actions
        .filter(action => action.status !== 'done')
        .filter(action => gate !== 'blocker' || (action.priority === 'P1' && action.phase === 'before-release'));

      for (const summary of candidates) {

        const action = actionsById.get(summary.id);

        if (!action) continue;

        if (!steps.has(action.id)) {
          steps.set(action.id, {
            actionId: action.id,
            title: action.title,
            rank: action.rank ?? null,
            gate,
            priority: action.priority?.level || null,
            status: action.status,
            completionCriteria: action.completionCriteria || null,
            owner: action.owner?.displayName || null,
            clears: []
          });
        }

        steps.get(action.id).clears.push(condition.id);

      }

      if (condition.actions.length === 0 && condition.clearedBy) {

        steps.set(condition.id, {
          actionId: null,
          title: condition.clearedBy,
          rank: null,
          gate,
          priority: null,
          status: 'proposed',
          completionCriteria: null,
          owner: null,
          clears: [condition.id]
        });

      }

    }

  }

  return [...steps.values()]
    .sort((left, right) =>
      GATES.indexOf(left.gate) - GATES.indexOf(right.gate) ||
      (left.rank ?? 999) - (right.rank ?? 999)
    )
    .slice(0, LIMITS.maxNextSteps);

}


// ---------------------------------------------------------------------
// Headline
// ---------------------------------------------------------------------

function buildHeadline({ verdict, counts, nextSteps, addressedRisks }) {

  switch (verdict.verdict) {

    case 'invalid':
      return 'Readiness cannot be assessed because the engineering context failed validation.';

    case 'blocked':
      // Blockers and warnings always come from M4 risks, so they are named
      // risks, matching the plan's wording.
      return `Blocked: ${count(counts.blocker, 'open risk')} must be cleared before release.` +
        (nextSteps[0] ? ` Start with: ${nextSteps[0].title}.` : '');

    case 'conditional':
      return `Conditional: no blockers, but ${count(counts.warning, 'open risk')} should be cleared before release.`;

    case 'unknown':
      return `Not enough evidence: nothing known blocks release, but ${count(counts.unknown, 'area')} could not be verified.`;

    default:
      return 'Ready for human approval: every known condition is cleared.' +
        (addressedRisks > 0 ? ' Confirm the completed work before approving.' : '');

  }

}


// ---------------------------------------------------------------------
// Findings: the verdict plus one finding per open condition
// ---------------------------------------------------------------------

function verdictSeverity(verdict, conditions) {

  if (verdict.verdict === 'blocked') {
    return conditions.some(condition => condition.gate === 'blocker' && condition.severity === 'critical')
      ? 'critical'
      : 'high';
  }

  if (verdict.verdict === 'conditional') return 'medium';

  if (verdict.verdict === 'unknown' || verdict.verdict === 'invalid') return 'unknown';

  return 'informational';

}


function buildFindings({ verdict, conditions, headline, score, nextSteps }) {

  const findings = [{
    id: 'M5:verdict',
    category: 'release-verdict',
    title: `Release readiness: ${verdict.label}`,
    severity: verdictSeverity(verdict, conditions),
    description: headline,
    recommendation: nextSteps[0]?.title || null,
    verdict: verdict.verdict,
    readinessScore: score,
    evidenceRefs: ['M5:evidence:readiness-score'],
    graphNodeIds: []
  }];

  for (const condition of conditions) {

    if (condition.gate === 'passed') continue;

    if (findings.length >= LIMITS.maxFindings) break;

    findings.push({
      id: condition.id,
      category: 'release-condition',
      title: condition.title,
      severity: condition.gate === 'unknown' ? 'unknown' : condition.severity,
      description: condition.reason,
      recommendation: condition.clearedBy,
      gate: condition.gate,
      gateLabel: condition.gateLabel,
      progress: condition.progress,
      dimension: condition.dimension,
      source: condition.source,
      riskId: condition.riskId,
      actionIds: condition.actions.map(action => action.id),
      evidenceRefs: [
        `M5:evidence:condition:${condition.id.replace(/^M5:condition:/, '')}`,
        ...condition.evidenceRefs
      ],
      graphNodeIds: condition.entityIds
    });

  }

  return findings;

}


// ---------------------------------------------------------------------
// Evidence: how the score was calculated and why each condition has its
// gate.
// ---------------------------------------------------------------------

function buildEvidence({ conditions, dimensions, score, verdict }) {

  const evidence = [{
    id: 'M5:evidence:readiness-score',
    source: 'M5',
    kind: 'readiness-score',
    description: `Readiness score ${score}/100: a weighted completion measure of the release conditions, not a probability of a successful release.`,
    verdict: verdict.verdict,
    formula: 'For each dimension, completion = sum(severity weight x progress credit) / sum(severity weight). Score = sum(dimension weight x completion).',
    dimensionWeights: Object.fromEntries(Object.entries(DIMENSIONS).map(([id, item]) => [id, item.weight])),
    severityWeights: { ...SEVERITY_WEIGHT },
    progressCredit: { ...PROGRESS_CREDIT },
    dimensions: Object.values(dimensions).map(dimension => ({
      id: dimension.id,
      label: dimension.label,
      weight: dimension.weight,
      completion: dimension.completion,
      contribution: dimension.contribution
    })),
    reasons: [
      'Blockers decide the verdict regardless of the score.',
      'Areas that could not be verified earn no credit; missing evidence is not evidence of safety.',
      'Work covered by completed Jira work earns full credit but must still be confirmed before approval.'
    ]
  }];

  for (const condition of conditions) {

    evidence.push({
      id: `M5:evidence:condition:${condition.id.replace(/^M5:condition:/, '')}`,
      source: 'M5',
      kind: 'release-condition',
      conditionId: condition.id,
      description: `${condition.title}: ${GATE_LABELS[condition.gate]}.`,
      reasons: [condition.reason, condition.clearedBy ? `Cleared when: ${condition.clearedBy}` : null].filter(Boolean),
      basedOn: condition.riskId || condition.origin,
      sourceEvidenceRefs: [
        ...condition.actions.map(action => `M4:evidence:rationale:${String(action.id).replace(/^M4:action:/, '')}`),
        ...condition.evidenceRefs
      ]
    });

  }

  return evidence;

}


/**
 * Approved-plan progress from S1, or the state that no plan is approved
 * yet (the architecture's "human approval of the mitigation plan" step).
 */
function mitigationPlanSummary(s1, openActions) {

  if (!s1) {
    return {
      approved: false,
      planId: null,
      stage: null,
      message: openActions.length > 0
        ? 'No mitigation plan has been approved yet. Approve the proposed plan to track its actions in Jira.'
        : null
    };
  }

  const counts = s1.summary?.counts || {};

  return {
    approved: true,
    planId: s1.summary?.planId || null,
    stage: s1.summary?.stage || null,
    stageLabel: s1.summary?.stageLabel || null,
    done: counts.progressDone ?? 0,
    total: counts.progressTotal ?? 0,
    mustDoOpen: counts.mustDoOpen ?? 0,
    overdue: counts.overdue ?? 0,
    notTracked: counts.notTracked ?? 0,
    acceptedRisks: s1.summary?.riskCoverage?.accepted ?? 0,
    newActionsSinceApproval: s1.summary?.drift?.newActions ?? 0,
    message: null
  };

}


/**
 * Verification progress from S2, or null when S2 has not run (no approved
 * plan). Verified work already reaches the conditions through M4 (finished
 * work counts only once verified); here it is reported.
 */
function verificationSummary(s2) {

  if (!s2) return null;

  const counts = s2.summary?.counts || {};

  return {
    stage: s2.summary?.stage || null,
    stageLabel: s2.summary?.stageLabel || null,
    verified: counts.verified ?? 0,
    total: counts.total ?? 0,
    ready: (counts.ready ?? 0) + (counts.stale ?? 0),
    needsReassessment: counts.needsReassessment ?? 0,
    notReady: counts.notReady ?? 0,
    selfVerified: counts.selfVerified ?? 0,
    headline: s2.summary?.headline || null
  };

}


function decisionRecord({ snapshotId, change, verdict, score, conditions }) {

  const digest = createHash('sha256')
    .update(JSON.stringify({
      snapshotId,
      issueKey: change.key,
      verdict: verdict.verdict,
      score,
      conditions: conditions.map(condition => [condition.id, condition.gate, condition.progress])
    }))
    .digest('hex')
    .slice(0, 16);

  return {
    id: `M5:decision:${digest}`,
    issueKey: change.key,
    snapshotId,
    verdict: verdict.verdict,
    readinessScore: score,
    status: 'awaiting-human-decision',
    requiresHumanApproval: true,
    note: 'ChangeLens assesses readiness; it never approves or blocks a release. An authorised engineer makes and records the release decision.'
  };

}


function failedResult(snapshotId, code, message, startedAt, inputs) {

  return createModuleResult({
    module: RELEASE_CONFIDENCE_MODULE_ID,
    snapshotId,
    status: MODULE_STATUS.FAILED,
    summary: {
      headline: 'Release readiness could not be assessed.',
      verdict: 'unknown',
      verdictLabel: 'Not enough evidence'
    },
    limitations: [limitation(code, message)],
    metadata: {
      analysisVersion: RELEASE_CONFIDENCE_VERSION,
      ruleSet: RELEASE_CONFIDENCE_RULE_SET,
      inputs,
      durationMs: Date.now() - startedAt
    }
  });

}


/**
 * Runs M5 — Release Confidence.
 *
 * @param {object} params
 * @param {object} params.snapshot     M0 context snapshot (read only).
 * @param {string} params.snapshotId   Snapshot identity.
 * @param {object} params.dependencies Upstream results by module ID
 *                                     ({ M1, M2, M4, M3? }).
 * @param {object} [params.metadata]   Extra execution metadata.
 * @returns A module result following the shared contract.
 */
export function analyzeReleaseConfidence({
  snapshot,
  snapshotId,
  dependencies = {},
  metadata = {}
} = {}) {

  const startedAt = Date.now();

  if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
    throw new Error('A valid context snapshot ID is required for Release Confidence.');
  }

  const m1 = dependencies.M1 || null;

  const m2 = dependencies.M2 || null;

  const m3 = dependencies.M3 || null;

  const m4 = dependencies.M4 || null;

  // S1 (optional): progress of the approved mitigation plan. Its Jira
  // work already reaches the conditions through M4's coverage; here it is
  // only reported, so the verdict never counts the same work twice.
  const s1 = isUsable(dependencies.S1) ? dependencies.S1 : null;

  // S2 (optional): verification of the plan's finished work. M4 already
  // counts finished plan work only once it is verified.
  const s2 = isUsable(dependencies.S2) ? dependencies.S2 : null;

  const inputs = describeInputs({ m1, m2, m3, m4 });


  // 1. Inputs.

  if (!isUsable(m1) || !isUsable(m2) || !isUsable(m4)) {
    return failedResult(
      snapshotId,
      'REQUIRED_INPUT_UNAVAILABLE',
      'Release confidence needs the blast radius, incident history and remediation results, and at least one is unavailable.',
      startedAt,
      inputs
    );
  }

  for (const [module, result] of [['M1', m1], ['M2', m2], ['M3', m3], ['M4', m4]]) {
    if (result && result.snapshotId && result.snapshotId !== snapshotId) {
      return failedResult(
        snapshotId,
        'INPUT_SNAPSHOT_MISMATCH',
        `The ${module} result belongs to a different context snapshot.`,
        startedAt,
        inputs
      );
    }
  }

  const change = readChange(snapshot);

  if (!change.key) {
    return failedResult(
      snapshotId,
      'CHANGE_UNAVAILABLE',
      'The context snapshot does not identify the Jira issue being changed.',
      startedAt,
      inputs
    );
  }

  const snapshotInvalid = snapshot?.validation?.status === 'invalid';


  // 2-3. Conditions with gates.

  const conditions = sortConditions(buildConditions({ m1, m3, m4 }));


  // 4. Score.

  const dimensions = scoreDimensions(conditions);

  const score = readinessScore(dimensions);

  const counts = countGates(conditions);


  // 5. Verdict.

  const verdict = decideVerdict({ counts, snapshotInvalid });


  // 6. Output.

  const nextSteps = buildNextSteps(conditions, m4);

  const riskConditions = conditions.filter(condition => condition.isRisk);

  const riskCount = gate => riskConditions.filter(condition => condition.gate === gate).length;

  const addressedRisks = riskConditions.filter(condition => condition.progress === 'addressed').length;

  const headline = buildHeadline({ verdict, counts, nextSteps, addressedRisks });

  const m4Actions = m4.data?.actions || [];

  const openActions = m4Actions.filter(action => action.status !== 'done');

  const codeContext = snapshot?.context?.codeContext?.provider === 'bitbucket'
    ? snapshot.context.codeContext
    : null;

  const codeRiskConditions = riskConditions.filter(condition =>
    condition.category === 'code-risk'
  );

  const codeFootprint = codeContext
    ? {
        status: codeContext.status || 'collected',
        changedFiles: (codeContext.changedFiles || []).length,
        changedSymbols: (codeContext.changedSymbols || []).length,
        findings: (codeContext.findings || []).length,
        risksInConditions: codeRiskConditions.length,
        openCodeRisks: codeRiskConditions.filter(condition => condition.gate !== 'passed').length,
        coverage: codeContext.coverage || {}
      }
    : null;

  const { overlay, unresolvedNodeIds } = buildGraphOverlay({
    graph: snapshot?.graph,
    change,
    conditions,
    verdict,
    m1,
    m2
  });

  const limitations = [];

  if (!isUsable(m3)) {
    limitations.push(limitation(
      'GOVERNANCE_UNAVAILABLE',
      'Change Governance results were not available, so required reviews, approvals and documentation updates are listed as not verified.',
      ['conditions', 'readinessScore', 'verdict']
    ));
  }

  if (m1.status === 'partial') {
    limitations.push(limitation(
      'BLAST_RADIUS_PARTIAL',
      'The blast radius was based on partial context, so some affected work or services may be missing.',
      ['conditions']
    ));
  }

  if (m2.status === 'partial') {
    limitations.push(limitation(
      'INCIDENT_HISTORY_PARTIAL',
      'Incident history could only be partly checked, so some past failures may be missing.',
      ['conditions']
    ));
  }

  if (codeContext && (
    codeContext.status === 'partial' ||
    codeContext.coverage?.truncated === true ||
    codeContext.coverage?.dependencyGraphComplete === false
  )) {
    limitations.push(limitation(
      'CODE_CONTEXT_PARTIAL',
      'Bitbucket code intelligence was partial or bounded, so some code risks may be missing from the release conditions.',
      ['conditions', 'readinessScore']
    ));
  }

  if (unresolvedNodeIds.length > 0) {
    limitations.push(limitation(
      'GRAPH_REFERENCE_MISSING',
      `${unresolvedNodeIds.length} referenced entities are not present in the context graph and were not highlighted.`,
      ['graphOverlay']
    ));
  }

  if (s2) {
    limitations.push(limitation(
      'VERIFICATION_COVERS_PLAN_ONLY',
      'Work in the approved mitigation plan counts only once it is verified with proof. Completed work outside the plan is taken as covering a risk; confirm it before approving the release.',
      ['conditions', 'verdict']
    ));
  } else {
    limitations.push(limitation(
      'NO_VERIFICATION_ENGINE',
      'Completed Jira work is taken as covering a risk; no mitigation plan is approved, so its outcome is not verified. Confirm it before approving the release.',
      ['conditions', 'verdict']
    ));
  }

  const verification = verificationSummary(s2);

  const mitigationPlan = mitigationPlanSummary(s1, openActions);

  limitations.push(limitation(
    'SCORE_IS_NOT_PROBABILITY',
    'The readiness score is a weighted completion measure that ranks how much known work is done. It is not a probability that the release will succeed.',
    ['readinessScore']
  ));


  const inputsComplete =
    m1.status === 'completed' &&
    m2.status === 'completed' &&
    m4.status === 'completed' &&
    isUsable(m3) &&
    m3.status === 'completed';

  const record = decisionRecord({ snapshotId, change, verdict, score, conditions });


  return createModuleResult({

    module: RELEASE_CONFIDENCE_MODULE_ID,

    snapshotId,

    status: inputsComplete ? MODULE_STATUS.COMPLETED : MODULE_STATUS.PARTIAL,

    summary: {
      headline,
      verdict: verdict.verdict,
      verdictLabel: verdict.label,
      verdictDescription: verdict.description,
      readinessScore: score,
      scoreMeaning: 'Weighted completion of the release conditions; not a probability of a successful release.',
      conditions: conditions.length,
      blockers: counts.blocker,
      warnings: counts.warning,
      unverified: counts.unknown,
      advisories: counts.advisory,
      passed: counts.passed,
      // Risk counts are M4's risk register, so they always agree with the
      // mitigation plan.
      risks: {
        total: riskConditions.length,
        open: riskConditions.length - riskCount('passed'),
        blocking: riskCount('blocker'),
        warning: riskCount('warning'),
        unverified: riskCount('unknown'),
        advisory: riskCount('advisory'),
        coveredByCompletedWork: addressedRisks
      },
      mustDoBeforeRelease: openActions.filter(
        action => action.priority?.level === 'P1' && action.phase === 'before-release'
      ).length,
      openActions: openActions.length,
      dimensions: Object.fromEntries(
        Object.values(dimensions).map(dimension => [dimension.id, {
          label: dimension.label,
          weight: dimension.weight,
          completion: dimension.completion
        }])
      ),
      nextSteps: nextSteps.map(step => step.title),
      governanceAssessed: isUsable(m3) && !m3.metadata?.unavailable,
      ...(codeFootprint ? { codeFootprint } : {}),
      mitigationPlan,
      verification,
      requiresHumanApproval: true,
      decisionId: record.id
    },

    findings: buildFindings({ verdict, conditions, headline, score, nextSteps }),

    graphOverlay: overlay,

    evidence: buildEvidence({ conditions, dimensions, score, verdict }),

    limitations,

    data: {

      change: {
        issueKey: change.key,
        summary: change.summary,
        nodeId: change.nodeId
      },

      verdict,

      readinessScore: score,

      dimensions: Object.values(dimensions),

      conditions,

      nextSteps,

      targetReleases: readTargetReleases(m1),

      decisionRecord: {
        ...record,
        mitigationPlanId: mitigationPlan.planId,
        verificationRevision: s2?.data?.revision ?? null
      },

      mitigationPlan,

      verification,

      ...(codeFootprint ? { codeFootprint } : {}),

      // Filled in by the request handler when a previous assessment for
      // the same user and issue exists (see reassessment.service.js).
      reassessment: null,

      inputs

    },

    metadata: {
      analysisVersion: RELEASE_CONFIDENCE_VERSION,
      ruleSet: RELEASE_CONFIDENCE_RULE_SET,
      inputs,
      durationMs: Date.now() - startedAt,
      ...metadata
    }

  });

}
