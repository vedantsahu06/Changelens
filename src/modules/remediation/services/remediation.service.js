/**
 * M4 — Remediation Intelligence analysis service.
 *
 * Answers "What should we do about the risks of this change, and in what
 * order?" using the results of M1 (Blast Radius), M2 (Incident Memory)
 * and, when available, M3 (Change Governance).
 *
 * Pipeline:
 *
 *   1. Check the inputs (M1 and M2 required, M3 optional).
 *   2. Build the risk register from upstream findings and gaps.
 *   3. Rank previous fixes by compatibility with this change.
 *   4. Generate mitigation actions for every risk.
 *   5. Prioritise the actions (P1 / P2 / P3) and assess risk coverage.
 *   6. Compare remediation strategies and recommend one.
 *   7. Draft the mitigation plan for human approval.
 *   8. Build findings, evidence, the graph overlay and the summary.
 *
 * Like M1 and M2, this service performs no network I/O and never modifies
 * the snapshot or the upstream results, so it is deterministic and
 * independently testable. Recommendations are proposals: M4 does not
 * approve plans, create Jira work or make release decisions.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  REMEDIATION_VERSION,
  REMEDIATION_RULE_SET,
  ACTION_TYPE_LABELS,
  LIMITS
} from '../config/remediation.config.js';

import {
  isUsable,
  describeInputs,
  readChange
} from './module-inputs.service.js';

import {
  buildRiskRegister
} from './risk-register.service.js';

import {
  evaluateHistoricalFixes
} from './historical-fix.service.js';

import {
  buildVerifiedOutcomeRefs
} from './verified-outcome.service.js';

import {
  generateActions
} from './action-generator.service.js';

import {
  prioritizeActions,
  assessRiskCoverage,
  worstSeverity
} from './prioritization.service.js';

import {
  compareStrategies
} from './strategy.service.js';

import {
  buildMitigationPlan
} from './plan.service.js';

import {
  buildGraphOverlay
} from './graph-overlay.service.js';

import {
  applyPlanTracking,
  removeTrackedWorkRisks
} from './plan-tracking.service.js';


export const REMEDIATION_MODULE_ID = 'M4';


function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


function unique(values) {

  return [...new Set(values.filter(Boolean))];

}


function limitation(code, message, affects = ['all']) {

  return {
    id: `m4:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
    source: 'M4',
    code,
    message,
    affects
  };

}


// ---------------------------------------------------------------------
// Findings: the prioritised recommendations
// ---------------------------------------------------------------------

function findingSeverity(action) {

  if (action.priority.level === 'P1') {
    return action.riskSeverity === 'critical' ? 'critical' : 'high';
  }

  if (action.priority.level === 'P2') return 'medium';

  return 'low';

}


function buildFindings({ actions, strategyComparison, risksById }) {

  const findings = [];

  const recommended = strategyComparison.strategies.find(
    item => item.id === strategyComparison.recommendedStrategyId
  );

  if (recommended) {

    findings.push({
      id: 'M4:strategy',
      category: 'remediation-strategy',
      title: `Recommended approach: ${recommended.name}`,
      severity: 'informational',
      description: strategyComparison.rationale,
      recommendation: recommended.mechanismPlan[0]?.description || recommended.pros[0] || null,
      strategyId: recommended.id,
      evidenceRefs: unique(recommended.historicalBasis.map(key => `M2:evidence:issue:${key}`)),
      graphNodeIds: unique(recommended.historicalBasis.map(key => `issue:${key}`))
    });

  }

  for (const action of actions) {

    if (action.status === 'done') continue;

    if (findings.length >= LIMITS.maxFindings) break;

    const mitigated = action.mitigates
      .map(id => risksById.get(id))
      .filter(Boolean);

    findings.push({
      id: `M4:recommendation:${action.id.replace(/^M4:action:/, '')}`,
      category: 'mitigation-recommendation',
      title: action.title,
      severity: findingSeverity(action),
      description: action.description,
      recommendation: action.steps[0] || null,
      actionId: action.id,
      actionType: action.type,
      actionTypeLabel: ACTION_TYPE_LABELS[action.type] || action.type,
      priority: action.priority.level,
      priorityLabel: action.priority.label,
      releaseBlocking: action.priority.releaseBlocking,
      status: action.status,
      mitigates: mitigated.map(risk => ({
        id: risk.id,
        title: risk.title,
        severity: risk.severity,
        source: risk.source
      })),
      evidenceRefs: unique([
        `M4:evidence:rationale:${action.id.replace(/^M4:action:/, '')}`,
        ...action.evidenceRefs
      ]),
      graphNodeIds: action.entityIds
    });

  }

  return findings;

}


// ---------------------------------------------------------------------
// Evidence: rationale for every recommendation, the upstream evidence it
// rests on, and the historical fix evaluation.
// ---------------------------------------------------------------------

function buildEvidence({ actions, risksById, historical, m1, m2, codeContext = null }) {

  const evidence = [];

  const referenced = new Set();

  for (const action of actions) {

    const mitigated = action.mitigates
      .map(id => risksById.get(id))
      .filter(Boolean);

    for (const ref of action.evidenceRefs) referenced.add(ref);

    evidence.push({
      id: `M4:evidence:rationale:${action.id.replace(/^M4:action:/, '')}`,
      source: 'M4',
      kind: 'recommendation-rationale',
      actionId: action.id,
      description: action.description,
      basis: action.basis || null,
      reasons: [
        ...mitigated.map(risk => `${risk.source}: ${risk.title}`),
        ...action.priority.reasons
      ],
      historicalBasis: action.historicalBasis,
      quotedLesson: action.quotedLesson || null,
      sourceEvidenceRefs: action.evidenceRefs
    });

  }

  for (const fix of historical.fixes) {

    evidence.push({
      id: `M4:evidence:historical-fix:${fix.key}`,
      source: 'M4',
      kind: 'historical-fix-evaluation',
      reference: fix.key,
      description: `${fix.key}: compatibility ${fix.compatibility} (${fix.verdict.replaceAll('-', ' ')}).`,
      reasons: fix.reasons,
      cautions: fix.cautions,
      sourceEvidenceRefs: [fix.evidenceRef]
    });

    referenced.add(fix.evidenceRef);

  }

  // Upstream evidence that the recommendations cite, copied so the
  // evidence trail is complete in one result.

  for (const [module, result] of [['M1', m1], ['M2', m2]]) {
    for (const item of result?.evidence || []) {
      if (item?.id && referenced.has(item.id)) {
        evidence.push({ ...item, origin: module });
      }
    }
  }

  // M0 Bitbucket code evidence referenced by code-risk actions or findings.
  for (const item of codeContext?.evidence || []) {
    if (item?.id && referenced.has(item.id)) {
      evidence.push({ ...item, origin: 'M0' });
    }
  }

  return evidence;

}


// ---------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------

function buildSummary({
  risks,
  actions,
  strategyComparison,
  inputsComplete,
  plan
}) {

  const open = actions.filter(action => action.status !== 'done');

  const byLevel = level => open.filter(action => action.priority.level === level).length;

  const outstandingRisks = risks.filter(risk => risk.status !== 'addressed');

  let residualRisk = worstSeverity(outstandingRisks.map(risk => risk.severity));

  if (!residualRisk) {
    residualRisk = risks.length > 0
      ? 'low'
      : inputsComplete ? 'none-detected' : 'unknown';
  }

  if (residualRisk === 'informational') residualRisk = 'low';


  const recommended = strategyComparison.strategies.find(
    item => item.id === strategyComparison.recommendedStrategyId
  );

  const blocking = byLevel('P1');

  // "Before release" counts only work that happens before release; a
  // required rollout step (a P1 action during rollout) is stated apart,
  // so the headline agrees with M5's release blockers.
  const mustDoBefore = open.filter(
    action => action.priority.level === 'P1' && action.phase !== 'during-release'
  ).length;

  const mustDoDuring = blocking - mustDoBefore;

  let headline;

  if (risks.length === 0) {
    headline = inputsComplete
      ? 'No risks needing mitigation were found for this change.'
      : 'No risks needing mitigation were found in the sources that could be checked.';
  } else if (open.length === 0) {
    headline = `All ${count(risks.length, 'identified risk')} are covered by completed work; verify it before release.`;
  } else {
    const parts = [
      mustDoBefore > 0
        ? `${count(mustDoBefore, 'action')} must be done before release`
        : mustDoDuring > 0
          ? `${count(mustDoDuring, 'action')} must be done during rollout`
          : `${count(open.length, 'mitigation action')} recommended`,
      mustDoBefore > 0 && mustDoDuring > 0
        ? `${count(mustDoDuring, 'more')} during rollout`
        : null,
      recommended && recommended.kind === 'fix'
        ? `recommended approach: ${recommended.name.charAt(0).toLowerCase()}${recommended.name.slice(1)}`
        : null
    ].filter(Boolean);
    headline = `${parts.join('; ')}.`;
    headline = headline.charAt(0).toUpperCase() + headline.slice(1);
  }


  const bySeverity = {};

  for (const risk of risks) {
    bySeverity[risk.severity] = (bySeverity[risk.severity] || 0) + 1;
  }

  const bySource = {};

  for (const risk of risks) {
    bySource[risk.source] = (bySource[risk.source] || 0) + 1;
  }


  return {
    headline,
    residualRisk,
    risksIdentified: risks.length,
    risksBySeverity: bySeverity,
    risksBySource: bySource,
    unaddressedRisks: risks.filter(risk => risk.status === 'unaddressed').length,
    inProgressRisks: risks.filter(risk => risk.status === 'in-progress').length,
    addressedRisks: risks.filter(risk => risk.status === 'addressed').length,
    actionsTotal: actions.length,
    openActions: open.length,
    releaseBlockingActions: blocking,
    mustDoBeforeRelease: mustDoBefore,
    mustDoDuringRollout: mustDoDuring,
    actionsByPriority: {
      P1: blocking,
      P2: byLevel('P2'),
      P3: byLevel('P3'),
      done: actions.length - open.length
    },
    topActions: open.slice(0, 3).map(action => action.title),
    recommendedStrategy: recommended?.id || null,
    recommendedStrategyName: recommended?.name || null,
    planId: plan.id,
    planStatus: plan.status
  };

}


function failedResult(snapshotId, code, message, startedAt, inputs) {

  return createModuleResult({

    module: REMEDIATION_MODULE_ID,

    snapshotId,

    status: MODULE_STATUS.FAILED,

    summary: {
      headline: 'Remediation analysis could not be performed.',
      residualRisk: 'unknown'
    },

    limitations: [limitation(code, message)],

    metadata: {
      analysisVersion: REMEDIATION_VERSION,
      ruleSet: REMEDIATION_RULE_SET,
      inputs,
      durationMs: Date.now() - startedAt
    }

  });

}


/**
 * Runs M4 — Remediation Intelligence.
 *
 * @param {object} params
 * @param {object} params.snapshot     M0 context snapshot (read only).
 * @param {string} params.snapshotId   Snapshot identity.
 * @param {object} params.dependencies Upstream results by module ID
 *                                     ({ M1, M2, M3? }).
 * @param {object} [params.metadata]   Extra execution metadata.
 * @param {object} [params.workflow]   Workflow state by module ID. When an
 *                                     approved plan exists, workflow.S1
 *                                     .tracking carries the status of its
 *                                     Jira work (see plan-tracking).
 * @returns A module result following the shared contract.
 */
export function analyzeRemediation({
  snapshot,
  snapshotId,
  dependencies = {},
  metadata = {},
  workflow = null
} = {}) {

  const tracking = workflow?.S1?.tracking || null;

  const startedAt = Date.now();

  if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
    throw new Error('A valid context snapshot ID is required for Remediation Intelligence.');
  }

  const m1 = dependencies.M1 || null;

  const m2 = dependencies.M2 || null;

  const m3 = dependencies.M3 || null;

  const inputs = describeInputs({ m1, m2, m3 });


  // 1. Inputs.

  if (!isUsable(m1) || !isUsable(m2)) {
    return failedResult(
      snapshotId,
      'REQUIRED_INPUT_UNAVAILABLE',
      'Remediation needs both the blast radius and the incident history results, and at least one is unavailable.',
      startedAt,
      inputs
    );
  }

  for (const [module, result] of [['M1', m1], ['M2', m2], ['M3', m3]]) {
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


  // 2. Risk register.

  // Jira work created for the approved plan is the mitigation itself,
  // never a new risk.
  const register = removeTrackedWorkRisks(
    buildRiskRegister({ m1, m2, m3, snapshot }),
    tracking
  );

  const codeContext = snapshot?.context?.codeContext?.provider === 'bitbucket'
    ? snapshot.context.codeContext
    : null;


  // 3. Previous fixes.

  const historical = evaluateHistoricalFixes(m2);

  // S3 retained verified outcomes (already ranked and permission-filtered
  // by M2) inform the plan and strategies.
  const verifiedOutcomes = buildVerifiedOutcomeRefs(m2);


  // 4-5. Actions, priorities and risk coverage.

  // Work tracked for the approved plan (S1) counts like any other
  // connected Jira work: done covers the action, in progress counts as
  // in progress, a task that has not started changes nothing.
  const generated = applyPlanTracking(generateActions({
    risks: register,
    m1,
    m2,
    change,
    historical
  }), tracking);

  const actions = prioritizeActions(generated, register);

  const risks = assessRiskCoverage(register, actions);

  const risksById = new Map(risks.map(risk => [risk.id, risk]));


  // 6. Strategies.

  const strategyComparison = compareStrategies({
    m2,
    actions,
    historical,
    change
  });


  // 7. Plan.

  const plan = buildMitigationPlan({
    actions,
    snapshotId,
    change,
    recommendedStrategyId: strategyComparison.recommendedStrategyId
  });


  // 8. Output.

  const { overlay, unresolvedNodeIds } = buildGraphOverlay({
    graph: snapshot?.graph,
    change,
    risks,
    actions,
    m1,
    m2
  });

  const limitations = [];

  if (!isUsable(m3)) {
    limitations.push(limitation(
      'GOVERNANCE_UNAVAILABLE',
      'Change Governance results (required reviews, approvals and documentation) were not available, so governance obligations are not part of this plan.',
      ['risks', 'actions']
    ));
  }

  if (m1.status === 'partial') {
    limitations.push(limitation(
      'BLAST_RADIUS_PARTIAL',
      'The blast radius was based on partial context, so some affected work or services may be missing from the plan.',
      ['risks']
    ));
  }

  if (m2.status === 'partial') {
    limitations.push(limitation(
      'INCIDENT_HISTORY_PARTIAL',
      'Incident history could only be partly checked, so some past failures and their fixes may be missing from the plan.',
      ['risks', 'strategies']
    ));
  }

  if (generated.length >= LIMITS.maxActions) {
    limitations.push(limitation(
      'ACTION_LIMIT_REACHED',
      `Only the first ${LIMITS.maxActions} mitigation actions are included.`,
      ['actions']
    ));
  }

  if (unresolvedNodeIds.length > 0) {
    limitations.push(limitation(
      'GRAPH_REFERENCE_MISSING',
      `${unresolvedNodeIds.length} referenced entities are not present in the context graph and were not highlighted.`,
      ['graphOverlay']
    ));
  }

  if (codeContext && (
    codeContext.status === 'partial' ||
    codeContext.coverage?.truncated === true ||
    codeContext.coverage?.dependencyGraphComplete === false
  )) {
    limitations.push(limitation(
      'CODE_CONTEXT_PARTIAL',
      'Bitbucket code intelligence was partial or bounded, so some changed code, dependency or code-risk findings may be missing from the plan.',
      ['risks', 'actions']
    ));
  }

  limitations.push(limitation(
    'DETERMINISTIC_RECOMMENDATIONS',
    'Recommendations come from explicit rules, the safeguard playbook and recorded history. They are proposals for an engineer to review, not verified fixes.',
    ['actions', 'strategies']
  ));


  const inputsComplete =
    m1.status === 'completed' &&
    m2.status === 'completed' &&
    isUsable(m3) &&
    m3.status === 'completed';


  return createModuleResult({

    module: REMEDIATION_MODULE_ID,

    snapshotId,

    status: inputsComplete ? MODULE_STATUS.COMPLETED : MODULE_STATUS.PARTIAL,

    summary: buildSummary({
      risks,
      actions,
      strategyComparison,
      inputsComplete,
      plan
    }),

    findings: buildFindings({ actions, strategyComparison, risksById }),

    graphOverlay: overlay,

    evidence: buildEvidence({ actions, risksById, historical, m1, m2, codeContext }),

    limitations,

    data: {

      change: {
        issueKey: change.key,
        summary: change.summary,
        nodeId: change.nodeId
      },

      // Risks with the actions that mitigate them and their coverage.
      risks: risks.map(({ issue, service, document, postmortem, match, ...risk }) => risk),

      // Prioritised mitigation actions (rank 1 first).
      actions,

      strategies: strategyComparison.strategies,

      recommendedStrategyId: strategyComparison.recommendedStrategyId,

      strategyRationale: strategyComparison.rationale,

      historicalFixes: historical.fixes,

      verifiedOutcomes: verifiedOutcomes.map(outcome => ({
        id: outcome.id,
        actionId: outcome.actionId,
        sourceIssueKey: outcome.sourceIssueKey,
        actionTitle: outcome.actionTitle,
        lesson: outcome.lesson,
        completionCriteria: outcome.completionCriteria,
        mechanisms: outcome.mechanisms,
        sharedMechanisms: outcome.sharedMechanisms,
        relevanceScore: outcome.relevanceScore,
        relevanceTier: outcome.relevanceTier,
        confidence: outcome.confidence,
        evidenceRef: outcome.evidenceRef,
        provenance: outcome.provenance
      })),

      approachesToAvoid: historical.avoid,

      targetMechanisms: historical.targetMechanisms,

      ...(codeContext
        ? {
            codeFootprint: {
              status: codeContext.status || 'collected',
              changedFiles: (codeContext.changedFiles || []).map(file => ({
                path: file.path,
                changeType: file.changeType,
                additions: file.additions,
                deletions: file.deletions,
                repositoryId: file.repositoryId
              })).slice(0, 40),
              changedSymbols: (codeContext.changedSymbols || []).map(symbol => ({
                name: symbol.name,
                kind: symbol.kind,
                filePath: symbol.filePath,
                changeType: symbol.changeType
              })).slice(0, 40),
              risks: (codeContext.findings || []).slice(0, 20).map(finding => ({
                id: finding.id,
                title: finding.title,
                severity: finding.severity,
                filePath: finding.filePath || null
              })),
              coverage: codeContext.coverage || {}
            }
          }
        : {}),

      mitigationPlan: plan,

      coverageMatrix: risks.map(risk => ({
        riskId: risk.id,
        severity: risk.severity,
        status: risk.status,
        actionIds: risk.actionIds
      })),

      inputs

    },

    metadata: {
      analysisVersion: REMEDIATION_VERSION,
      ruleSet: REMEDIATION_RULE_SET,
      inputs,
      durationMs: Date.now() - startedAt,
      ...metadata
    }

  });

}
