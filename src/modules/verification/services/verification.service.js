/**
 * S2 — Verification Engine analysis service.
 *
 * Answers: "Did the mitigation work actually fix what it was meant to?"
 *
 * Inputs:
 *   - S1's result (the approved plan's actions and their Jira work);
 *   - M4's result (the risks those actions mitigate);
 *   - the verification state (workflow.S2, loaded by
 *     workflow-loader.service.js): recorded verifications, the live state
 *     of the work and the re-checked proof.
 *
 * Output (module-result contract): one row per planned action with its
 * verification state, the reasons and automatic checks behind it and the
 * proof; verification status per risk ("verified and unresolved risks");
 * findings for what needs attention (failed verification, finished
 * must-do work nobody verified, verifications that went stale); a graph
 * overlay; and the full verification trail as evidence.
 *
 * Pure and deterministic: no I/O, never changes Jira or the records.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  LIMITS,
  POLICY,
  PROOF_KIND_LABELS,
  REASSESS_STATES,
  VERIFIABLE_STATES,
  VERIFICATION_RULE_SET,
  VERIFICATION_STATES,
  VERIFICATION_STATE_LABELS,
  VERIFICATION_VERSION
} from '../config/verification.config.js';

import { proofKey } from './verification-model.service.js';


export const VERIFICATION_MODULE_ID = 'S2';

const USABLE = new Set([MODULE_STATUS.COMPLETED, MODULE_STATUS.PARTIAL]);

// Limitations that describe the method, not missing data.
const METHOD_LIMITATIONS = new Set(['VERIFICATION_IS_RECORDED_JUDGEMENT', 'EXTERNAL_PROOF_UNCHECKED']);

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'unknown', 'low', 'informational'];


export const VERIFICATION_STAGES = Object.freeze({
  NOTHING_TO_VERIFY: 'nothing-to-verify',
  WAITING_FOR_WORK: 'waiting-for-work',
  VERIFYING: 'verifying',
  NEEDS_REASSESSMENT: 'needs-reassessment',
  VERIFIED: 'verified'
});

export const VERIFICATION_STAGE_LABELS = Object.freeze({
  'nothing-to-verify': 'Nothing to verify',
  'waiting-for-work': 'Waiting for the work to finish',
  verifying: 'Verifying',
  'needs-reassessment': 'Plan needs reassessment',
  verified: 'All verified'
});


/**
 * Verification status of a risk, worst first. The graph colours each
 * entity by the worst status of the risks on it.
 */
const RISK_STATUS = Object.freeze({
  reassess: { label: 'Verification failed', tone: 'high' },
  unresolved: { label: 'Unresolved', tone: 'high' },
  accepted: { label: 'Accepted risk', tone: 'critical' },
  'in-progress': { label: 'Work not finished', tone: 'medium' },
  'awaiting-verification': { label: 'Awaiting verification', tone: 'low' },
  'covered-elsewhere': { label: 'Covered by other work, not verified', tone: 'unknown' },
  verified: { label: 'Verified', tone: 'passed' }
});

const RISK_STATUS_ORDER = Object.keys(RISK_STATUS);


function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


function limitation(code, message, affects = ['all']) {

  return { code, message, affects };

}


function shortId(actionId) {

  return String(actionId).replace(/^M4:action:/, '');

}


function severityRank(severity) {

  const index = SEVERITY_ORDER.indexOf(severity);

  return index === -1 ? SEVERITY_ORDER.length : index;

}


// ---------------------------------------------------------------------
// Proof as the current user may see it
// ---------------------------------------------------------------------

/**
 * A stored proof prepared for display. Proof the current user cannot
 * open - or whose access could not be confirmed - is shown only as "a
 * proof you cannot open", without its title or reference, so nothing leaks
 * from sources they have no access to. External links are the only proof
 * ChangeLens cannot check at all and are always labelled as unchecked.
 */
export function presentProof(proof, status) {

  const base = {
    kind: proof.kind,
    kindLabel: PROOF_KIND_LABELS[proof.kind] || 'Proof'
  };

  if (status?.deleted) {
    return { ...base, ref: null, title: proof.kind === 'attachment' ? proof.title : null, accessible: false, deleted: true, detail: 'Removed since verification' };
  }

  if (status?.accessible === false) {
    return { ...base, ref: null, title: null, accessible: false, deleted: false, hidden: true, detail: 'You cannot open this proof' };
  }

  const external = proof.kind === 'link';

  // A checkable proof is shown only after access was confirmed for this
  // user. A missing status (for example beyond the check cap) or a failed
  // re-check is handled in the safe direction: hide its name and reference.
  if (!external && status?.accessible !== true) {
    return {
      ...base,
      ref: null,
      title: null,
      accessible: status?.accessible ?? null,
      hidden: true,
      external: false,
      deleted: false,
      detail: 'Proof access could not be checked'
    };
  }

  const url = proof.kind === 'link'
    ? proof.ref
    : proof.kind === 'confluence'
      ? status?.url || null
      : null;

  return {
    ...base,
    ref: proof.ref,
    issueKey: proof.kind === 'attachment' ? proof.issueKey : proof.kind === 'jira' ? proof.ref : null,
    title: status?.title || proof.title || proof.ref,
    detail: status?.detail || proof.detail || null,
    url,
    accessible: status?.accessible ?? null,
    external,
    deleted: false
  };

}


function presentAttempt(attempt, proofStatus) {

  if (!attempt) return null;

  return {
    id: attempt.id,
    outcome: attempt.outcome,
    at: attempt.at,
    by: attempt.by || null,
    workKey: attempt.workKey,
    note: attempt.note || null,
    failureReason: attempt.failureReason || null,
    criteria: attempt.criteria || null,
    selfVerified: Boolean(attempt.selfVerified),
    proofs: (attempt.proofs || []).map(proof => presentProof(proof, proofStatus[proofKey(proof)]))
  };

}


// ---------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------

export function buildVerificationItems({ s1, state }) {

  const derivedItems = state?.items || {};

  const proofStatus = state?.proofStatus || {};

  const entries = state?.record?.entries || {};

  const liveWork = state?.work || {};

  const rows = [];

  for (const item of s1?.data?.items || []) {

    if (item.decision !== 'planned') continue;

    // Approved actions M4 no longer needs and nobody started: nothing to
    // verify.
    if (!item.stillProposed && item.status === 'not-tracked') continue;

    const derived = derivedItems[item.actionId] || {
      state: VERIFICATION_STATES.NOT_READY,
      label: VERIFICATION_STATE_LABELS['not-ready'],
      reasons: ['Verification state is unavailable.'],
      checks: [],
      attempt: null
    };

    const live = liveWork[item.actionId] || null;

    const visible = Boolean(item.work?.visible && live && live.visible !== false);

    const attempts = entries[item.actionId]?.attempts || [];

    rows.push({
      order: item.order,
      actionId: item.actionId,
      title: item.title,
      type: item.type,
      phase: item.phase,
      priority: item.priority,
      mustDo: Boolean(item.mustDo),
      riskIds: item.riskIds || [],
      riskTitles: item.riskTitles || [],
      riskSeverity: item.riskSeverity || null,
      evidenceRefs: item.evidenceRefs || [],
      entityIds: item.entityIds || [],
      completionCriteria: item.completionCriteria || null,
      expectedEvidence: item.expectedEvidence || null,
      owner: item.owner || null,
      work: item.work
        ? {
            issueKey: item.work.issueKey,
            jiraStatus: item.work.jiraStatus || null,
            summary: item.work.summary || null,
            resolution: visible ? live.resolution || null : null,
            resolvedAt: visible ? live.resolvedAt || null : null,
            assignee: visible ? live.assignee?.displayName || null : null,
            visible
          }
        : null,
      // Files attached to the work, offered as proof.
      attachments: visible ? (live.attachments || []).slice(0, LIMITS.maxAttachmentsPerWork) : [],
      state: derived.state,
      stateLabel: derived.label,
      reasons: derived.reasons,
      checks: derived.checks,
      current: presentAttempt(derived.attempt, proofStatus),
      previousOutcome: derived.previousOutcome || null,
      history: attempts
        .slice()
        .reverse()
        .slice(0, 6)
        .map(attempt => ({
          outcome: attempt.outcome,
          at: attempt.at,
          by: attempt.by?.displayName || null,
          workKey: attempt.workKey,
          failureReason: attempt.failureReason || null,
          revokedAt: attempt.revokedAt || null,
          revokedBy: attempt.revokedBy?.displayName || null,
          revokeReason: attempt.revokeReason || null
        })),
      canVerify: VERIFIABLE_STATES.has(derived.state),
      canRevoke: Boolean(derived.attempt),
      needsReassessment: REASSESS_STATES.has(derived.state)
    });

  }

  return rows;

}


export function summarizeVerification(rows) {

  const by = value => rows.filter(row => row.state === value).length;

  const verified = by(VERIFICATION_STATES.VERIFIED);

  const counts = {
    total: rows.length,
    verified,
    ready: by(VERIFICATION_STATES.READY),
    stale: by(VERIFICATION_STATES.STALE),
    failed: by(VERIFICATION_STATES.FAILED),
    closedWithoutFix: by(VERIFICATION_STATES.CLOSED_WITHOUT_FIX),
    notReady: by(VERIFICATION_STATES.NOT_READY),
    unavailable: by(VERIFICATION_STATES.UNAVAILABLE),
    selfVerified: rows.filter(row => row.state === VERIFICATION_STATES.VERIFIED && row.current?.selfVerified).length,
    mustDoTotal: rows.filter(row => row.mustDo).length,
    mustDoUnverified: rows.filter(row => row.mustDo && row.state !== VERIFICATION_STATES.VERIFIED).length,
    mustDoAwaiting: rows.filter(row => row.mustDo && (row.state === VERIFICATION_STATES.READY || row.state === VERIFICATION_STATES.STALE)).length
  };

  counts.needsReassessment = counts.failed + counts.closedWithoutFix;

  counts.outstanding = counts.total - verified;

  counts.progressPercent = counts.total === 0 ? 100 : Math.round((verified / counts.total) * 100);

  return counts;

}


export function verificationStage(counts) {

  if (counts.total === 0) return VERIFICATION_STAGES.NOTHING_TO_VERIFY;

  if (counts.needsReassessment > 0) return VERIFICATION_STAGES.NEEDS_REASSESSMENT;

  if (counts.verified === counts.total) return VERIFICATION_STAGES.VERIFIED;

  if (counts.ready + counts.stale + counts.verified === 0) return VERIFICATION_STAGES.WAITING_FOR_WORK;

  return VERIFICATION_STAGES.VERIFYING;

}


function buildHeadline(stage, counts) {

  switch (stage) {

    case VERIFICATION_STAGES.NOTHING_TO_VERIFY:
      return 'The approved plan has no actions to verify.';

    case VERIFICATION_STAGES.VERIFIED:
      return `All ${count(counts.total, 'planned action')} are verified with proof.`;

    case VERIFICATION_STAGES.NEEDS_REASSESSMENT:
      return `${count(counts.needsReassessment, 'action')} did not pass verification; reassess the plan. ${counts.verified} of ${counts.total} verified.`;

    case VERIFICATION_STAGES.WAITING_FOR_WORK:
      return `No planned work is finished yet. ${count(counts.total, 'action')} will need verification.`;

    default: {
      const parts = [`${counts.verified} of ${count(counts.total, 'planned action')} verified`];
      const awaiting = counts.ready + counts.stale;
      if (awaiting > 0) parts.push(`${awaiting} ready to verify`);
      if (counts.notReady > 0) parts.push(`${counts.notReady} not finished yet`);
      return `${parts.join(', ')}.`;
    }

  }

}


// ---------------------------------------------------------------------
// Risks: verified and unresolved
// ---------------------------------------------------------------------

export function buildRiskVerification({ m4, s1, rows }) {

  const rowsByAction = new Map(rows.map(row => [row.actionId, row]));

  const dropped = new Map(
    (s1?.data?.items || [])
      .filter(item => item.decision === 'dropped')
      .map(item => [item.actionId, item])
  );

  return (m4?.data?.risks || []).map(risk => {

    const planItems = (s1?.data?.items || []).filter(item => item.riskIds?.includes(risk.id));

    const related = planItems.map(item => rowsByAction.get(item.actionId)).filter(Boolean);

    const droppedRelated = planItems.filter(item => dropped.has(item.actionId));

    let status;

    // Same rule as M4 and M5: a risk is mitigated once one of its planned
    // actions is (here: verified), so the graph agrees with the verdict.
    if (related.some(row => row.state === VERIFICATION_STATES.VERIFIED)) status = 'verified';
    else if (related.some(row => row.needsReassessment)) status = 'reassess';
    else if (related.some(row => row.state === VERIFICATION_STATES.READY || row.state === VERIFICATION_STATES.STALE)) status = 'awaiting-verification';
    else if (related.length > 0) status = 'in-progress';
    else if (risk.status === 'addressed') status = 'covered-elsewhere';
    else if (droppedRelated.length > 0) status = 'accepted';
    else status = 'unresolved';

    return {
      riskId: risk.id,
      title: risk.title,
      severity: risk.severity,
      source: risk.source,
      entityIds: risk.entityIds || [],
      status,
      statusLabel: RISK_STATUS[status].label,
      tone: RISK_STATUS[status].tone,
      actionIds: related.map(row => row.actionId),
      verifiedActions: related.filter(row => row.state === VERIFICATION_STATES.VERIFIED).length,
      plannedActions: related.length,
      dropReasons: droppedRelated.map(item => item.dropReason).filter(Boolean)
    };

  }).sort((left, right) =>
    RISK_STATUS_ORDER.indexOf(left.status) - RISK_STATUS_ORDER.indexOf(right.status) ||
    severityRank(left.severity) - severityRank(right.severity)
  );

}


// ---------------------------------------------------------------------
// Graph overlay
// ---------------------------------------------------------------------


export function buildGraphOverlay({ risks, rootNodeId, counts, stage, snapshot, m4, rows = [] }) {
  const nodes = new Set((snapshot?.graph?.nodes || []).map(node => node.id));
  const checkNodes = nodes.size > 0;

  const perNode = new Map();

  // Only risks with planned actions that have been tracked or verified
  // participate in the verification overlay. Planned actions nobody has
  // started yet are shown by S1 ("Not tracked"); they have no verification
  // state to colour. Other M4 risks remain available in S2.data.risks.
  const rowsByAction = new Map((rows || []).map(row => [row.actionId, row]));

  const hasVerificationWork = actionId => {
    const row = rowsByAction.get(actionId);
    return Boolean(row && (row.work?.issueKey || row.state !== 'not-ready' || row.current));
  };

  const verifiableRisks = risks.filter(risk =>
    (risk.actionIds || []).some(hasVerificationWork)
  );

  for (const risk of verifiableRisks) {
    for (const nodeId of risk.entityIds) {
      if (checkNodes && !nodes.has(nodeId)) continue;
      if (!perNode.has(nodeId)) perNode.set(nodeId, []);
      perNode.get(nodeId).push(risk);
    }
  }

  const annotations = [];

  for (const [nodeId, nodeRisks] of perNode) {
    const worst = nodeRisks
      .map(risk => risk.status)
      .sort((left, right) =>
        RISK_STATUS_ORDER.indexOf(left) - RISK_STATUS_ORDER.indexOf(right)
      )[0];

    const verified = nodeRisks.filter(risk => risk.status === 'verified').length;

    annotations.push({
      targetType: 'node',
      targetId: nodeId,
      nodeId,
      kind: 'verification-status',
      tone: RISK_STATUS[worst].tone,
      severity: nodeRisks
        .map(risk => risk.severity)
        .sort((a, b) => severityRank(a) - severityRank(b))[0] || 'unknown',
      label: nodeRisks.length > 1 && worst !== 'verified'
        ? `${RISK_STATUS[worst].label} · ${verified}/${nodeRisks.length} risks verified`
        : RISK_STATUS[worst].label,
      status: worst,
      riskIds: nodeRisks.map(risk => risk.riskId),
      riskTitles: nodeRisks.map(risk => risk.title).slice(0, 3),
      actionIds: [...new Set(nodeRisks.flatMap(risk => risk.actionIds))]
    });
  }

  if (rootNodeId && (!checkNodes || nodes.has(rootNodeId))) {
    annotations.push({
      targetType: 'node',
      targetId: rootNodeId,
      nodeId: rootNodeId,
      kind: 'verification-plan-status',
      tone: stage === VERIFICATION_STAGES.VERIFIED
        ? 'passed'
        : stage === VERIFICATION_STAGES.NEEDS_REASSESSMENT
          ? 'high'
          : 'medium',
      severity: 'informational',
      label: `${counts.verified}/${counts.total} verified`
    });
  }

  const highlightedNodeIds = annotations.map(annotation => annotation.nodeId);
  const highlighted = new Set(highlightedNodeIds);
  const edges = new Map((snapshot?.graph?.edges || []).map(edge => [edge.id, edge]));

  const highlightedEdgeIds = (m4?.graphOverlay?.highlightedEdgeIds || []).filter(id => {
    const edge = edges.get(id);
    return edge && highlighted.has(edge.source) && highlighted.has(edge.target);
  });

  return { highlightedNodeIds, highlightedEdgeIds, annotations };
}



// ---------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------

function evidenceRefFor(row) {

  return row.current ? [`S2:evidence:${shortId(row.actionId)}:${row.current.id.slice(0, 8)}`] : [];

}


function nodesFor(row, risks) {

  return [...new Set(risks.filter(risk => risk.actionIds.includes(row.actionId)).flatMap(risk => risk.entityIds))];

}


function buildFindings({ rows, counts, stage, risks }) {

  const findings = [];

  for (const row of rows.filter(item => item.needsReassessment).slice(0, 6)) {
    findings.push({
      id: `S2:reassess:${shortId(row.actionId)}`,
      category: 'verification-failed',
      title: row.state === VERIFICATION_STATES.CLOSED_WITHOUT_FIX
        ? `${row.work?.issueKey || 'The work'} was closed without a fix: ${row.title}`
        : `Verification failed: ${row.title}`,
      severity: row.mustDo ? 'high' : 'medium',
      description: row.reasons.join(' '),
      recommendation: 'Reassess the plan: track follow-up work for this action, or drop it with a reason and accept the risk.',
      actionIds: [row.actionId],
      evidenceRefs: evidenceRefFor(row),
      graphNodeIds: nodesFor(row, risks)
    });
  }

  const mustDoAwaiting = rows.filter(row => row.mustDo && (row.state === VERIFICATION_STATES.READY || row.state === VERIFICATION_STATES.STALE));

  if (mustDoAwaiting.length > 0) {
    findings.push({
      id: 'S2:must-do-unverified',
      category: 'verification-pending',
      title: `${count(mustDoAwaiting.length, 'must-do action')} finished but not verified`,
      severity: 'high',
      description: `${mustDoAwaiting.map(row => row.title).join('; ')}. The release blockers they cover stay open until each outcome is verified with proof.`,
      recommendation: 'Check each outcome against its definition of done and record the verification with proof.',
      actionIds: mustDoAwaiting.map(row => row.actionId),
      evidenceRefs: [],
      graphNodeIds: [...new Set(mustDoAwaiting.flatMap(row => nodesFor(row, risks)))]
    });
  }

  const otherAwaiting = rows.filter(row => !row.mustDo && (row.state === VERIFICATION_STATES.READY || row.state === VERIFICATION_STATES.STALE));

  if (otherAwaiting.length > 0) {
    findings.push({
      id: 'S2:ready',
      category: 'verification-pending',
      title: `${count(otherAwaiting.length, 'action')} ready to verify`,
      severity: 'medium',
      description: otherAwaiting.map(row => row.title).join('; '),
      recommendation: 'Verify each outcome with proof.',
      actionIds: otherAwaiting.map(row => row.actionId),
      evidenceRefs: [],
      graphNodeIds: [...new Set(otherAwaiting.flatMap(row => nodesFor(row, risks)))]
    });
  }

  for (const row of rows.filter(item => item.state === VERIFICATION_STATES.STALE).slice(0, 5)) {
    findings.push({
      id: `S2:stale:${shortId(row.actionId)}`,
      category: 'verification-stale',
      title: `Verify again: ${row.title}`,
      severity: 'medium',
      description: row.reasons.join(' '),
      recommendation: 'Verify the current outcome with current proof.',
      actionIds: [row.actionId],
      evidenceRefs: evidenceRefFor(row),
      graphNodeIds: nodesFor(row, risks)
    });
  }

  const unavailable = rows.filter(row => row.state === VERIFICATION_STATES.UNAVAILABLE);

  if (unavailable.length > 0) {
    findings.push({
      id: 'S2:work-unavailable',
      category: 'verification-unavailable',
      title: `${count(unavailable.length, 'action')} cannot be verified: the Jira work is not visible`,
      severity: 'medium',
      description: unavailable.map(row => `${row.title} (${row.work?.issueKey || 'no key'})`).join('; '),
      recommendation: 'Restore access to the work, or track the action with work you can see.',
      actionIds: unavailable.map(row => row.actionId),
      evidenceRefs: [],
      graphNodeIds: []
    });
  }

  const selfVerified = rows.filter(row => row.state === VERIFICATION_STATES.VERIFIED && row.current?.selfVerified);

  if (selfVerified.length > 0) {
    findings.push({
      id: 'S2:self-verified',
      category: 'verification-independence',
      title: `${count(selfVerified.length, 'action')} verified by the person who did the work`,
      severity: 'low',
      description: selfVerified.map(row => row.title).join('; '),
      recommendation: 'Ask a second reviewer to confirm, especially for must-do actions.',
      actionIds: selfVerified.map(row => row.actionId),
      evidenceRefs: selfVerified.flatMap(evidenceRefFor),
      graphNodeIds: []
    });
  }

  if (stage === VERIFICATION_STAGES.VERIFIED) {
    findings.push({
      id: 'S2:all-verified',
      category: 'verification-complete',
      title: 'Every planned action is verified',
      severity: 'informational',
      description: `${count(counts.total, 'action')} verified with proof.`,
      recommendation: 'Review the release verdict and record the release decision.',
      actionIds: rows.map(row => row.actionId),
      evidenceRefs: rows.flatMap(evidenceRefFor),
      graphNodeIds: []
    });
  }

  return findings;

}


// ---------------------------------------------------------------------
// Evidence: the full verification trail
// ---------------------------------------------------------------------

function buildEvidence({ rows, state }) {

  const evidence = [];

  const proofStatus = state?.proofStatus || {};

  const entries = state?.record?.entries || {};

  for (const row of rows) {

    for (const attempt of entries[row.actionId]?.attempts || []) {

      evidence.push({
        id: `S2:evidence:${shortId(row.actionId)}:${attempt.id.slice(0, 8)}`,
        source: 'S2',
        kind: 'verification-result',
        type: 'verification-result',
        title: row.title,
        actionId: row.actionId,
        outcome: attempt.outcome,
        current: row.current?.id === attempt.id,
        workKey: attempt.workKey,
        criteria: attempt.criteria || null,
        by: attempt.by || null,
        at: attempt.at,
        selfVerified: Boolean(attempt.selfVerified),
        note: attempt.note || null,
        failureReason: attempt.failureReason || null,
        revokedAt: attempt.revokedAt || null,
        revokedBy: attempt.revokedBy || null,
        revokeReason: attempt.revokeReason || null,
        proofs: (attempt.proofs || []).map(proof => presentProof(proof, proofStatus[proofKey(proof)]))
      });

    }

  }

  return evidence;

}


function notExecuted(snapshotId, code, message, startedAt) {

  return createModuleResult({
    module: VERIFICATION_MODULE_ID,
    snapshotId,
    status: MODULE_STATUS.NOT_EXECUTED,
    summary: { headline: message, stage: null },
    limitations: [limitation(code, message)],
    metadata: {
      analysisVersion: VERIFICATION_VERSION,
      ruleSet: VERIFICATION_RULE_SET,
      durationMs: Date.now() - startedAt,
      reason: message
    }
  });

}


/**
 * @param {object} params
 * @param {object} params.dependencies { S1, M4 }
 * @param {object} params.workflow     { S1, S2 }
 */
export function analyzeVerification({
  snapshot,
  snapshotId,
  dependencies = {},
  workflow = null,
  metadata = {}
} = {}) {

  const startedAt = Date.now();

  if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
    throw new Error('A valid context snapshot ID is required for Verification.');
  }

  const s1 = dependencies.S1 || null;

  const m4 = dependencies.M4 || null;

  const state = workflow?.S2 ? { ...workflow.S2, work: workflow.S1?.work || {} } : null;

  if (!state) {
    return notExecuted(snapshotId, 'PREREQUISITES_REQUIRED', 'Verification starts once a mitigation plan is approved and its work is tracked.', startedAt);
  }

  if (!USABLE.has(s1?.status) || !USABLE.has(m4?.status)) {
    return notExecuted(snapshotId, 'DEPENDENCY_UNAVAILABLE', 'The approved plan or the remediation analysis is unavailable, so verification cannot be shown.', startedAt);
  }


  const rows = buildVerificationItems({ s1, state });

  const counts = summarizeVerification(rows);

  const stage = verificationStage(counts);

  const risks = buildRiskVerification({ m4, s1, rows });

  const rootNodeId = snapshot?.graph?.rootId || m4.data?.change?.nodeId || null;

  const graphOverlay = buildGraphOverlay({ risks, rootNodeId, counts, stage, snapshot, m4, rows });

  const findings = buildFindings({ rows, counts, stage, risks });


  const limitations = (state.warnings || []).map(warning => limitation(warning.code, warning.message, ['items']));

  // Problems reading the plan's Jira work (S1) affect verification too.
  for (const warning of workflow?.S1?.warnings || []) {
    limitations.push(limitation(warning.code, `${warning.message} Unreadable work is not counted as verified.`, ['items']));
  }

  if (rows.some(row => row.current?.proofs?.some(proof => proof.external))) {
    limitations.push(limitation('EXTERNAL_PROOF_UNCHECKED', 'Links outside Jira and Confluence are recorded as given; ChangeLens cannot open them.', ['items']));
  }

  limitations.push(limitation(
    'VERIFICATION_IS_RECORDED_JUDGEMENT',
    'A verification records a person\'s confirmation against the definition of done, with proof. ChangeLens checks that the proof exists and that you can open it, not what it shows.',
    ['items']
  ));


  const riskCounts = risks.reduce((totals, risk) => {
    totals[risk.status] = (totals[risk.status] || 0) + 1;
    return totals;
  }, {});

  const nextActions = rows
    .filter(row => row.needsReassessment || row.canVerify)
    .sort((left, right) => Number(right.needsReassessment) - Number(left.needsReassessment) || Number(right.mustDo) - Number(left.mustDo) || left.order - right.order)
    .slice(0, 3)
    .map(row => `${row.needsReassessment ? 'Reassess' : 'Verify'}: ${row.title}`);


  return createModuleResult({

    module: VERIFICATION_MODULE_ID,

    snapshotId,

    status: limitations.some(item => !METHOD_LIMITATIONS.has(item.code))
      ? MODULE_STATUS.PARTIAL
      : MODULE_STATUS.COMPLETED,

    summary: {
      headline: buildHeadline(stage, counts),
      stage,
      stageLabel: VERIFICATION_STAGE_LABELS[stage],
      counts,
      risks: { total: risks.length, ...riskCounts },
      nextActions
    },

    findings,

    graphOverlay,

    evidence: buildEvidence({ rows, state }),

    limitations,

    data: {
      revision: state.record?.revision ?? 0,
      planId: s1.summary?.planId || null,
      items: rows,
      risks,
      accepted: (s1.data?.items || [])
        .filter(item => item.decision === 'dropped')
        .map(item => ({ actionId: item.actionId, title: item.title, dropReason: item.dropReason || null, riskTitles: item.riskTitles || [] })),
      history: (state.record?.history || []).slice(-20).reverse(),
      policy: { minProofs: POLICY.minProofs, allowSelfVerification: POLICY.allowSelfVerification }
    },

    metadata: {
      analysisVersion: VERIFICATION_VERSION,
      ruleSet: VERIFICATION_RULE_SET,
      durationMs: Date.now() - startedAt,
      ...metadata
    }

  });

}
