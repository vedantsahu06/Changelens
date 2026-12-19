/**
 * S3 — Knowledge Retention analysis service.
 *
 * Answers: "Which verified outcomes are kept so future changes learn from
 * them, and what retained knowledge from earlier changes is relevant here?"
 *
 * Inputs:
 *   - S2's result (the verified planning outcomes, their current
 *     verification attempt, proof as the current user may see it, and the
 *     risks they cover);
 *   - the S3 workflow state (workflow.S3, loaded by
 *     workflow-loader.service.js): the current change's retained record
 *     and permission-filtered retained outcomes from other changes.
 *
 * Only S2-verified outcomes can be retained. The analyzer never writes
 * anything and never decides that a person signed off; it reports what is
 * retained, what still needs a person's sign-off, and what retained
 * knowledge from earlier changes relates to this change.
 *
 * Output (module-result contract): outcome summary, findings, a graph
 * overlay of retained knowledge, the retained mitigation and verification
 * records as evidence, and data for the panel and Rovo.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  KNOWLEDGE_RETENTION_RULE_SET,
  KNOWLEDGE_RETENTION_VERSION,
  LIMITS,
  RETENTION_POLICY,
  RETENTION_STAGES,
  RETENTION_STAGE_LABELS,
  RETENTION_STATES
} from '../config/knowledge-retention.config.js';

import {
  activeEntries,
  knowledgeEvidenceId
} from './knowledge-model.service.js';

import {
  detectMechanisms,
  getMechanismLabel,
  intersect
} from '../../incident-memory/services/text-analysis.service.js';


export const KNOWLEDGE_RETENTION_MODULE_ID = 'S3';

const USABLE = new Set([MODULE_STATUS.COMPLETED, MODULE_STATUS.PARTIAL]);

// Limitations that describe the method or intentional permission filtering,
// not missing data that makes the analysis partial.
const METHOD_LIMITATIONS = new Set([
  'RETENTION_IS_REVIEWED_KNOWLEDGE',
  'KNOWLEDGE_ACCESS_FILTERED'
]);

const RETENTION_STATE_ORDER = ['needs-review', 'awaiting-retention', 'withdrawn', 'outdated', 'retained'];


function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


function limitation(code, message, affects = ['all']) {

  return { code, message, affects };

}


function shortId(id) {

  return String(id || '').replace(/^S3:outcome:/, '').slice(0, 8);

}


function actorName(actor) {

  return actor?.displayName || null;

}


function riskNodesFor(item, risks) {

  const riskIds = new Set(item.riskIds || []);

  return [...new Set(
    risks
      .filter(risk => riskIds.has(risk.riskId))
      .flatMap(risk => risk.entityIds || [])
  )];

}


// ---------------------------------------------------------------------
// Verified outcomes and their retention state
// ---------------------------------------------------------------------

/**
 * Builds one row per S2-verified planned action, plus retained entries
 * whose verification is no longer current ("needs review").
 */
export function buildKnowledgeItems({ s2, state, issueKey = null }) {

  const rows = s2?.data?.items || [];

  const entries = state?.record?.entries || {};

  const sourceKey = state?.record?.issueKey || issueKey || '';

  const items = [];

  const matchedActionAttempts = new Set();

  for (const row of rows) {

    // Only outcomes a person verified in S2 are eligible; failed, stale,
    // not-ready and closed-without-fix work is never retained.
    if (row.state !== 'verified' || row.current?.outcome !== 'verified') continue;

    const entry = entries[row.actionId] || null;

    const activeForAttempt = Boolean(
      entry &&
      entry.status === RETENTION_STATES.RETAINED &&
      entry.verification?.attemptId === row.current.id
    );

    if (activeForAttempt) {
      matchedActionAttempts.add(row.actionId);
    }

    let retentionState;

    if (activeForAttempt) {
      retentionState = 'retained';
    } else if (entry && entry.status === RETENTION_STATES.RETAINED) {
      retentionState = 'outdated';
    } else if (entry && entry.status === RETENTION_STATES.WITHDRAWN && entry.verification?.attemptId === row.current.id) {
      retentionState = 'withdrawn';
    } else {
      retentionState = 'awaiting-retention';
    }

    items.push({
      id: knowledgeEvidenceId(entry?.sourceIssueKey || sourceKey, row.actionId),
      actionId: row.actionId,
      title: row.title,
      type: row.type || null,
      phase: row.phase || null,
      priority: row.priority || null,
      mustDo: Boolean(row.mustDo),
      riskIds: row.riskIds || [],
      riskTitles: row.riskTitles || [],
      riskSeverity: row.riskSeverity || null,
      evidenceRefs: row.evidenceRefs || [],
      entityIds: row.entityIds || [],
      completionCriteria: row.completionCriteria || null,
      expectedEvidence: row.expectedEvidence || null,
      work: row.work || null,
      verification: row.current
        ? {
            attemptId: row.current.id,
            outcome: row.current.outcome,
            at: row.current.at,
            by: row.current.by || null,
            selfVerified: Boolean(row.current.selfVerified),
            note: row.current.note || null,
            criteria: row.current.criteria || null,
            proofs: row.current.proofs || []
          }
        : null,
      retentionState,
      retained: activeForAttempt
        ? {
            outcomeId: entry.id,
            retainedAt: entry.retainedAt,
            retainedBy: entry.retainedBy || null,
            signOff: entry.signOff || null,
            lesson: entry.lesson || null,
            sourceIssueKey: entry.sourceIssueKey
          }
        : null,
      previousRetained: entry && entry.status === RETENTION_STATES.RETAINED && !activeForAttempt
        ? {
            outcomeId: entry.id,
            retainedAt: entry.retainedAt,
            retainedBy: entry.retainedBy || null,
            lesson: entry.lesson || null,
            attemptId: entry.verification?.attemptId || null
          }
        : null,
      withdrawn: entry?.status === RETENTION_STATES.WITHDRAWN
        ? {
            at: entry.withdrawn?.at || null,
            by: entry.withdrawn?.by || null,
            reason: entry.withdrawn?.reason || null
          }
        : null,
      canRetain: !activeForAttempt
    });

  }

  // Active retained entries whose S2 verification no longer matches the
  // current verified attempt are flagged for review; they stay stored
  // until a person withdraws or re-retains them.
  const rowsByAction = new Map(rows.map(row => [row.actionId, row]));

  const needsReview = [];

  for (const entry of activeEntries(state?.record)) {

    const row = rowsByAction.get(entry.actionId);

    // If the action has a currently verified row, the item list above
    // already shows the outdated retained copy ("outdated") and lets the
    // person re-retain the current verification or withdraw it.
    if (row && row.state === 'verified' && row.current?.outcome === 'verified') {
      continue;
    }

    needsReview.push({
      actionId: entry.actionId,
      title: entry.actionTitle,
      outcomeId: entry.id,
      sourceIssueKey: entry.sourceIssueKey || sourceKey,
      retainedAt: entry.retainedAt,
      retainedBy: entry.retainedBy || null,
      signOff: entry.signOff || null,
      lesson: entry.lesson || null,
      verification: entry.verification || null,
      riskIds: entry.riskIds || [],
      riskTitles: entry.riskTitles || [],
      reason: row
        ? `The verification for this action is now "${row.stateLabel || row.state}" rather than verified.`
        : 'This action is no longer verified in the current plan.',
      canWithdraw: true
    });

  }

  return { items, needsReview };

}


// ---------------------------------------------------------------------
// Shared retained outcomes (permission-filtered by the loader)
// ---------------------------------------------------------------------

function changeMechanismsFromSnapshot(snapshot) {

  const issue = snapshot?.context?.jira?.issue || {};

  const text = [
    issue.summary,
    issue.description,
    ...(Array.isArray(issue.labels) ? issue.labels : []),
    ...(Array.isArray(snapshot?.context?.jira?.components)
      ? snapshot.context.jira.components.map(component => typeof component === 'string' ? component : component?.name)
      : [])
  ].filter(Boolean).join('\n');

  return detectMechanisms(text);

}


/**
 * Prepares a retained outcome from another change for display. Proof
 * references stay in the stored entry; only the proof count and kinds are
 * shown here, because the current user may not be able to open every
 * linked proof document.
 */
export function presentSharedOutcome(entry, changeMechanisms = []) {

  const sharedMechanisms = intersect(entry.mechanisms || [], changeMechanisms);

  const allMechanisms = new Set([...(entry.mechanisms || []), ...changeMechanisms]);

  const relevanceScore = allMechanisms.size === 0
    ? 0
    : Math.round((sharedMechanisms.length / allMechanisms.size) * 1000) / 1000;

  const proofKinds = [...new Set((entry.verification?.proofs || []).map(proof => proof.kind).filter(Boolean))];

  return {
    outcomeId: entry.id,
    sourceIssueKey: entry.sourceIssueKey,
    sourceIssueSummary: entry.sourceIssueSummary || null,
    actionId: entry.actionId,
    actionTitle: entry.actionTitle,
    actionType: entry.actionType || null,
    riskTitles: entry.riskTitles || [],
    riskSeverity: entry.riskSeverity || null,
    sourceEvidenceCount: (entry.evidenceRefs || []).length,
    completionCriteria: entry.completionCriteria || null,
    lesson: entry.lesson || null,
    mechanisms: entry.mechanisms || [],
    technologies: entry.technologies || [],
    verification: {
      at: entry.verification?.at || null,
      by: entry.verification?.by || null,
      selfVerified: Boolean(entry.verification?.selfVerified),
      proofCount: (entry.verification?.proofs || []).length,
      proofKinds
    },
    signOff: entry.signOff || null,
    retainedAt: entry.retainedAt || null,
    retainedBy: entry.retainedBy || null,
    relevance: {
      sharedMechanisms,
      sharedMechanismLabels: sharedMechanisms.map(getMechanismLabel),
      relevant: sharedMechanisms.length > 0,
      score: relevanceScore
    },
    evidenceRef: knowledgeEvidenceId(entry.sourceIssueKey, entry.actionId)
  };

}


function buildSharedOutcomes({ state, snapshot, currentIssueKey }) {

  const changeMechanisms = changeMechanismsFromSnapshot(snapshot);

  return (state?.outcomes || [])
    .filter(entry => entry.sourceIssueKey !== currentIssueKey)
    .map(entry => presentSharedOutcome(entry, changeMechanisms))
    .sort((left, right) =>
      Number(right.relevance.relevant) - Number(left.relevance.relevant) ||
      right.relevance.score - left.relevance.score ||
      String(right.retainedAt || '').localeCompare(String(left.retainedAt || ''))
    )
    .slice(0, LIMITS.maxOutcomesInResult);

}


// ---------------------------------------------------------------------
// Stage, headline, findings
// ---------------------------------------------------------------------

export function retentionStage({ items, needsReview, s2 }) {

  if (needsReview.length > 0) return RETENTION_STAGES.NEEDS_REVIEW;

  if (items.length === 0) {
    const total = s2?.summary?.counts?.total || 0;
    return total > 0
      ? RETENTION_STAGES.WAITING_FOR_VERIFIED_OUTCOMES
      : RETENTION_STAGES.NOTHING_TO_RETAIN;
  }

  const retained = items.filter(item => item.retentionState === 'retained').length;

  if (retained === items.length) return RETENTION_STAGES.RETAINED;

  if (retained > 0) return RETENTION_STAGES.PARTIALLY_RETAINED;

  return RETENTION_STAGES.READY_TO_RETAIN;

}


function buildHeadline({ stage, counts, s2 }) {

  switch (stage) {

    case RETENTION_STAGES.WAITING_FOR_VERIFIED_OUTCOMES: {
      const total = s2?.summary?.counts?.total || 0;
      return `No outcome is verified yet (${counts.verified} of ${total} planned actions). Retention starts after S2 verification.`;
    }

    case RETENTION_STAGES.READY_TO_RETAIN:
      return `${count(counts.verified, 'verified outcome')} ready to retain; a person reviews and signs off each one.`;

    case RETENTION_STAGES.PARTIALLY_RETAINED:
      return `${counts.retained} of ${count(counts.verified, 'verified outcome')} retained for future changes. ${counts.awaitingRetention} still to sign off.`;

    case RETENTION_STAGES.RETAINED:
      return `All ${count(counts.verified, 'verified outcome')} retained for future changes.`;

    case RETENTION_STAGES.NEEDS_REVIEW:
      return `${count(counts.needsReview, 'retained outcome')} no longer match${counts.needsReview === 1 ? 'es' : ''} the current verification; review or withdraw.`;

    default:
      return 'No planned action is verified yet, so there is nothing to retain.';

  }

}


function buildFindings({ items, needsReview, sharedOutcomes, counts, stage, risks, graphNodeIds }) {

  const findings = [];

  for (const entry of needsReview.slice(0, 5)) {
    findings.push({
      id: `S3:needs-review:${shortId(entry.outcomeId)}`,
      category: 'knowledge-needs-review',
      title: `Review retained outcome: ${entry.title}`,
      severity: 'medium',
      description: entry.reason,
      recommendation: 'Withdraw the retained outcome, or retain the current verified outcome again after review.',
      actionIds: [entry.actionId],
      evidenceRefs: [knowledgeEvidenceId(entry.sourceIssueKey, entry.actionId)],
      graphNodeIds: riskNodesFor(entry, risks)
    });
  }

  const awaiting = items.filter(item => item.retentionState !== 'retained');

  if (awaiting.length > 0) {
    findings.push({
      id: 'S3:ready-to-retain',
      category: 'knowledge-pending',
      title: `${count(awaiting.length, 'verified outcome')} not retained yet`,
      severity: 'low',
      description: awaiting.map(item => item.title).join('; '),
      recommendation: 'Review each verified outcome, add an optional post-release lesson and sign it off to retain it for future changes.',
      actionIds: awaiting.map(item => item.actionId),
      evidenceRefs: awaiting.map(item => item.id),
      graphNodeIds: [...new Set(awaiting.flatMap(item => riskNodesFor(item, risks)))]
    });
  }

  if (stage === RETENTION_STAGES.RETAINED) {
    findings.push({
      id: 'S3:retained',
      category: 'knowledge-retained',
      title: 'Verified outcomes retained for future changes',
      severity: 'informational',
      description: `${count(counts.verified, 'verified outcome')} signed off. Future incident and remediation analyses can cite them.`,
      recommendation: 'Future changes can reuse this verified knowledge; confirm it still fits their context.',
      actionIds: items.map(item => item.actionId),
      evidenceRefs: items.map(item => item.id),
      graphNodeIds: []
    });
  }

  const relevant = sharedOutcomes.filter(outcome => outcome.relevance.relevant);

  if (relevant.length > 0) {
    findings.push({
      id: 'S3:relevant-outcomes',
      category: 'knowledge-reuse',
      title: `${count(relevant.length, 'retained verified outcome')} relate${relevant.length === 1 ? 's' : ''} to this change`,
      severity: 'informational',
      description: relevant
        .slice(0, 5)
        .map(outcome => `${outcome.sourceIssueKey}: ${outcome.actionTitle} (${outcome.relevance.sharedMechanisms.map(getMechanismLabel).join(', ')})`)
        .join('; '),
      recommendation: 'Review these verified outcomes as candidates to reuse or adapt; they are evidence to consider, not proof they apply here.',
      actionIds: [],
      evidenceRefs: relevant.map(outcome => outcome.evidenceRef),
      graphNodeIds: relevant
        .map(outcome => `issue:${outcome.sourceIssueKey}`)
        .filter(nodeId => graphNodeIds.has(nodeId))
    });
  }

  return findings;

}


// ---------------------------------------------------------------------
// Graph overlay
// ---------------------------------------------------------------------

export function buildKnowledgeGraphOverlay({
  items,
  needsReview,
  sharedOutcomes,
  snapshot,
  s2,
  rootNodeId,
  counts,
  stage
}) {

  const nodes = new Set((snapshot?.graph?.nodes || []).map(node => node.id));

  const checkNodes = nodes.size > 0;

  const risks = s2?.data?.risks || [];

  const perNode = new Map();

  const addNodeState = (nodeId, state) => {
    if (checkNodes && !nodes.has(nodeId)) return;
    if (!perNode.has(nodeId)) perNode.set(nodeId, { states: new Set(), titles: [] });
    perNode.get(nodeId).states.add(state);
  };

  for (const item of items) {
    for (const nodeId of riskNodesFor(item, risks)) {
      addNodeState(nodeId, item.retentionState === 'retained' ? 'retained' : 'awaiting-retention');
      perNode.get(nodeId)?.titles.push(item.title);
    }
  }

  for (const entry of needsReview) {
    for (const nodeId of riskNodesFor(entry, risks)) {
      addNodeState(nodeId, 'needs-review');
      perNode.get(nodeId)?.titles.push(entry.title);
    }
  }

  const annotations = [];

  for (const [nodeId, info] of perNode) {

    const states = [...info.states];

    const worst = RETENTION_STATE_ORDER.find(state => states.includes(state)) || 'retained';

    const tone = worst === 'retained'
      ? 'passed'
      : worst === 'needs-review'
        ? 'medium'
        : 'low';

    const label = worst === 'retained'
      ? 'Verified outcome retained'
      : worst === 'needs-review'
        ? 'Retained outcome needs review'
        : 'Verified outcome not retained yet';

    annotations.push({
      targetType: 'node',
      targetId: nodeId,
      nodeId,
      kind: 'knowledge-retention-status',
      tone,
      severity: worst === 'needs-review' ? 'medium' : 'informational',
      label: states.length > 1
        ? `${label} · ${counts.retained}/${Math.max(1, counts.verified)} retained`
        : label,
      status: worst,
      titles: info.titles.slice(0, 3)
    });

  }

  // Connections to retained historical knowledge from other changes,
  // only where that source issue is already an entity in this graph.
  const connections = [];

  for (const outcome of sharedOutcomes) {

    const nodeId = `issue:${outcome.sourceIssueKey}`;

    const inContextGraph = !checkNodes || nodes.has(nodeId);

    connections.push({
      outcomeId: outcome.outcomeId,
      sourceIssueKey: outcome.sourceIssueKey,
      nodeId,
      inContextGraph,
      sharedMechanisms: outcome.relevance.sharedMechanisms,
      sharedMechanismLabels: outcome.relevance.sharedMechanismLabels || []
    });

    if (inContextGraph && !perNode.has(nodeId)) {
      annotations.push({
        targetType: 'node',
        targetId: nodeId,
        nodeId,
        kind: 'retained-knowledge',
        tone: 'passed',
        severity: 'informational',
        label: 'Retained verified outcome',
        outcomeId: outcome.outcomeId,
        sharedMechanisms: outcome.relevance.sharedMechanisms
      });
    }

  }

  if (rootNodeId && (!checkNodes || nodes.has(rootNodeId))) {
    annotations.push({
      targetType: 'node',
      targetId: rootNodeId,
      nodeId: rootNodeId,
      kind: 'knowledge-plan-status',
      tone: stage === RETENTION_STAGES.RETAINED
        ? 'passed'
        : stage === RETENTION_STAGES.NEEDS_REVIEW
          ? 'medium'
          : 'low',
      severity: 'informational',
      label: `${counts.retained}/${counts.verified} retained`
    });
  }

  const highlightedNodeIds = [...new Set(annotations.map(annotation => annotation.nodeId))];

  const highlighted = new Set(highlightedNodeIds);

  const edges = new Map((snapshot?.graph?.edges || []).map(edge => [edge.id, edge]));

  const preferred = (s2?.graphOverlay?.highlightedEdgeIds || []).filter(id => {
    const edge = edges.get(id);
    return edge && highlighted.has(edge.source) && highlighted.has(edge.target);
  });

  const extra = [...edges.values()]
    .filter(edge => highlighted.has(edge.source) && highlighted.has(edge.target))
    .map(edge => edge.id);

  const highlightedEdgeIds = [...new Set([...preferred, ...extra])].slice(0, 80);

  return { highlightedNodeIds, highlightedEdgeIds, annotations, connections };

}


// ---------------------------------------------------------------------
// Evidence: retained mitigation and verification records
// ---------------------------------------------------------------------

function buildEvidence({ items, needsReview, sharedOutcomes, state }) {

  const evidence = [];

  for (const item of items) {

    const retained = item.retained;

    evidence.push({
      id: item.id,
      source: 'S3',
      kind: 'knowledge-outcome',
      type: 'knowledge-outcome',
      title: item.title,
      actionId: item.actionId,
      retentionState: item.retentionState,
      completionCriteria: item.completionCriteria,
      expectedEvidence: item.expectedEvidence,
      riskTitles: item.riskTitles,
      sourceEvidenceRefs: item.evidenceRefs || [],
      entityIds: item.entityIds || [],
      workKey: item.work?.issueKey || null,
      verification: item.verification
        ? {
            attemptId: item.verification.attemptId,
            at: item.verification.at,
            by: item.verification.by,
            selfVerified: item.verification.selfVerified,
            note: item.verification.note,
            criteria: item.verification.criteria,
            proofs: item.verification.proofs
          }
        : null,
      retainedAt: retained?.retainedAt || null,
      retainedBy: retained?.retainedBy || null,
      signOff: retained?.signOff || null,
      lesson: retained?.lesson || null,
      withdrawn: item.withdrawn || null,
      provenance: {
        module: 'S3',
        sourceIssueKey: state?.record?.issueKey || null,
        outcomeId: retained?.outcomeId || null
      }
    });

  }

  for (const entry of needsReview) {

    evidence.push({
      id: knowledgeEvidenceId(entry.sourceIssueKey || state?.record?.issueKey || '', entry.actionId),
      source: 'S3',
      kind: 'knowledge-outcome',
      type: 'knowledge-outcome',
      title: entry.title,
      actionId: entry.actionId,
      retentionState: 'needs-review',
      completionCriteria: null,
      expectedEvidence: null,
      riskTitles: entry.riskTitles || [],
      sourceEvidenceRefs: entry.evidenceRefs || [],
      entityIds: entry.entityIds || [],
      workKey: entry.verification?.workKey || null,
      verification: entry.verification || null,
      retainedAt: entry.retainedAt,
      retainedBy: entry.retainedBy,
      signOff: entry.signOff,
      lesson: entry.lesson,
      withdrawn: null,
      reason: entry.reason,
      provenance: {
        module: 'S3',
        sourceIssueKey: state?.record?.issueKey || null,
        outcomeId: entry.outcomeId
      }
    });

  }

  for (const outcome of sharedOutcomes) {

    evidence.push({
      id: outcome.evidenceRef,
      source: 'S3',
      kind: 'retained-outcome',
      type: 'retained-outcome',
      title: outcome.actionTitle,
      retentionState: 'retained',
      provenance: {
        module: 'S3',
        outcomeId: outcome.outcomeId,
        sourceIssueKey: outcome.sourceIssueKey,
        sourceIssueSummary: outcome.sourceIssueSummary,
        retainedAt: outcome.retainedAt,
        retainedBy: outcome.retainedBy,
        signOff: outcome.signOff,
        verification: outcome.verification,
        lesson: outcome.lesson,
        mechanisms: outcome.mechanisms,
        relevance: outcome.relevance
      }
    });

  }

  return evidence;

}


// ---------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------

function notExecuted(snapshotId, code, message, startedAt) {

  return createModuleResult({
    module: KNOWLEDGE_RETENTION_MODULE_ID,
    snapshotId,
    status: MODULE_STATUS.NOT_EXECUTED,
    summary: { headline: message, stage: null },
    limitations: [limitation(code, message)],
    metadata: {
      analysisVersion: KNOWLEDGE_RETENTION_VERSION,
      ruleSet: KNOWLEDGE_RETENTION_RULE_SET,
      durationMs: Date.now() - startedAt,
      reason: message
    }
  });

}


/**
 * @param {object} params
 * @param {object} params.dependencies { S2 }
 * @param {object} params.workflow     { S1, S2, S3 }
 */
export function analyzeKnowledgeRetention({
  snapshot,
  snapshotId,
  dependencies = {},
  workflow = null,
  metadata = {}
} = {}) {

  const startedAt = Date.now();

  if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
    throw new Error('A valid context snapshot ID is required for Knowledge Retention.');
  }

  const s2 = dependencies.S2 || null;

  const state = workflow?.S3 || null;

  if (!state) {
    return notExecuted(
      snapshotId,
      'PREREQUISITES_REQUIRED',
      'Knowledge retention starts once a mitigation plan is approved and its actions are verified.',
      startedAt
    );
  }

  if (!USABLE.has(s2?.status)) {
    return notExecuted(
      snapshotId,
      'DEPENDENCY_UNAVAILABLE',
      'The verification results are unavailable, so retained knowledge cannot be evaluated.',
      startedAt
    );
  }

  const risks = s2?.data?.risks || [];

  const snapshotIssueKey = snapshot?.context?.jira?.issue?.key || snapshot?.issueKey || null;

  const { items, needsReview } = buildKnowledgeItems({ s2, state, issueKey: snapshotIssueKey });

  const sharedOutcomes = buildSharedOutcomes({
    state,
    snapshot,
    currentIssueKey: state?.record?.issueKey || snapshotIssueKey
  });

  const counts = {
    verified: items.length,
    retained: items.filter(item => item.retentionState === 'retained').length,
    awaitingRetention: items.filter(item => item.retentionState !== 'retained').length,
    withdrawn: items.filter(item => item.retentionState === 'withdrawn').length,
    needsReview: needsReview.length,
    sharedOutcomes: sharedOutcomes.length,
    relevantSharedOutcomes: sharedOutcomes.filter(outcome => outcome.relevance.relevant).length
  };

  const stage = retentionStage({ items, needsReview, s2 });

  const rootNodeId = snapshot?.graph?.rootId ||
    (snapshotIssueKey ? `issue:${snapshotIssueKey}` : (s2?.graphOverlay?.highlightedNodeIds?.[0] || null));

  const graphOverlay = buildKnowledgeGraphOverlay({
    items,
    needsReview,
    sharedOutcomes,
    snapshot,
    s2,
    rootNodeId,
    counts,
    stage
  });

  const graphNodeIds = new Set(
    (snapshot?.graph?.nodes || []).map(node => node.id)
  );

  const findings = buildFindings({
    items,
    needsReview,
    sharedOutcomes,
    counts,
    stage,
    risks,
    graphNodeIds
  });

  const limitations = (state.warnings || []).map(warning =>
    limitation(warning.code, warning.message, ['outcomes'])
  );

  if (state.hiddenCount > 0) {
    limitations.push(limitation(
      'KNOWLEDGE_ACCESS_FILTERED',
      'Some retained outcomes come from changes you cannot open and were not shown.',
      ['outcomes']
    ));
  }

  limitations.push(limitation(
    'RETENTION_IS_REVIEWED_KNOWLEDGE',
    'A retained outcome records a mitigation that was verified for an earlier change. It is evidence to consider, not proof that it applies to this change.',
    ['outcomes']
  ));

  const nextActions = [
    ...needsReview.slice(0, 2).map(entry => `Review retained outcome: ${entry.title}`),
    ...items
      .filter(item => item.retentionState !== 'retained')
      .slice(0, 3)
      .map(item => `Retain: ${item.title}`)
  ].slice(0, 3);

  return createModuleResult({

    module: KNOWLEDGE_RETENTION_MODULE_ID,

    snapshotId,

    status: limitations.some(item => !METHOD_LIMITATIONS.has(item.code))
      ? MODULE_STATUS.PARTIAL
      : MODULE_STATUS.COMPLETED,

    summary: {
      headline: buildHeadline({ stage, counts, s2 }),
      stage,
      stageLabel: RETENTION_STAGE_LABELS[stage],
      counts,
      nextActions
    },

    findings,

    graphOverlay,

    evidence: buildEvidence({ items, needsReview, sharedOutcomes, state }),

    limitations,

    data: {
      revision: state.record?.revision ?? 0,
      items,
      needsReview,
      outcomes: sharedOutcomes,
      connections: graphOverlay.connections,
      history: (state.record?.history || []).slice(-20).reverse(),
      policy: {
        requireVerifiedOutcome: RETENTION_POLICY.requireVerifiedOutcome,
        requireSignOff: RETENTION_POLICY.requireSignOff,
        retentionDays: RETENTION_POLICY.retentionDays
      }
    },

    metadata: {
      analysisVersion: KNOWLEDGE_RETENTION_VERSION,
      ruleSet: KNOWLEDGE_RETENTION_RULE_SET,
      durationMs: Date.now() - startedAt,
      ...metadata
    }

  });

}
