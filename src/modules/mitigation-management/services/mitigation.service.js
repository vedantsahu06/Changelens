/**
 * S1 — Mitigation Management analysis service.
 *
 * Answers: "Is the approved mitigation plan being carried out?"
 *
 * Inputs:
 *   - M4's result for the current snapshot (what should be done, with the
 *     approved plan's Jira work already applied to its coverage);
 *   - the approved plan record and the live status of its Jira work
 *     (workflow.S1, loaded by workflow-loader.service.js).
 *
 * Output (module-result contract): one tracker row per approved action
 * with its owner, due date, definition of done and Jira status; coverage
 * of every M4 risk by the plan; drift since approval (new actions M4 now
 * proposes, approved actions it no longer needs); attention findings
 * (overdue, untracked must-do work, unowned work, accepted risks); a
 * graph overlay of mitigation status per risk; and the verification queue
 * S2 consumes ("mitigation results").
 *
 * Like the analytical modules, this service performs no I/O, so it is
 * deterministic and testable. It never changes Jira or the plan.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  MITIGATION_VERSION,
  MITIGATION_RULE_SET,
  PLAN_STAGES,
  PLAN_STAGE_LABELS,
  DECISIONS,
  ITEM_STATUS,
  ITEM_STATUS_LABELS,
  LIMITS
} from '../config/mitigation.config.js';


export const MITIGATION_MODULE_ID = 'S1';

const OPEN_STATUSES = new Set([ITEM_STATUS.NOT_TRACKED, ITEM_STATUS.TODO, ITEM_STATUS.IN_PROGRESS]);

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'unknown', 'low', 'informational'];


function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


function limitation(code, message, affects = ['all']) {

  return {
    id: `s1:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
    source: 'S1',
    code,
    message,
    affects
  };

}


function isUsable(result) {

  return result?.status === 'completed' || result?.status === 'partial';

}


function today(nowIso) {

  return String(nowIso || new Date().toISOString()).slice(0, 10);

}


function worstSeverity(values) {

  const present = values.filter(Boolean);

  return SEVERITY_ORDER.find(severity => present.includes(severity)) || null;

}


// ---------------------------------------------------------------------
// Tracker rows
// ---------------------------------------------------------------------

function itemStatus(item, live) {

  if (item.decision === DECISIONS.DROPPED) return ITEM_STATUS.DROPPED;

  if (!item.work) return ITEM_STATUS.NOT_TRACKED;

  if (!live || live.visible === false) return ITEM_STATUS.UNAVAILABLE;

  return live.workStatus || ITEM_STATUS.TODO;

}


export function buildTrackerItems({ record, work = {}, m4, nowIso, tracking = null }) {

  const actionsById = new Map((m4?.data?.actions || []).map(action => [action.id, action]));

  const date = today(nowIso);

  return (record?.items || []).map((item, index) => {

    const live = work[item.actionId] || null;

    const status = itemStatus(item, live);

    const visible = Boolean(live && live.visible !== false);

    // Once work is tracked, Jira is the source of truth for the owner and
    // the due date (people update them there).
    const owner = (visible && live.assignee) || item.owner || null;

    const dueDate = (visible && live.dueDate) || item.dueDate || null;

    const open = OPEN_STATUSES.has(status);

    const m4Action = actionsById.get(item.actionId) || null;

    return {
      order: index + 1,
      actionId: item.actionId,
      title: item.title,
      description: item.description,
      type: item.type,
      phase: item.phase,
      priority: item.priority,
      mustDo: item.priority === 'P1' && item.phase === 'before-release',
      riskIds: item.riskIds || [],
      riskTitles: item.riskTitles || [],
      riskSeverity: item.riskSeverity || null,
      evidenceRefs: item.evidenceRefs || [],
      entityIds: item.entityIds || [],
      completionCriteria: item.completionCriteria,
      expectedEvidence: item.expectedEvidence,
      steps: item.steps || [],
      decision: item.decision,
      dropReason: item.dropReason || null,
      status,
      statusLabel: ITEM_STATUS_LABELS[status],
      owner,
      dueDate,
      overdue: Boolean(open && dueDate && dueDate < date),
      work: item.work
        ? {
            issueKey: (visible && live.key) || item.work.issueKey,
            issueId: item.work.issueId || null,
            mode: item.work.mode,
            kind: item.work.kind || null,
            jiraStatus: visible ? live.status || null : null,
            summary: visible ? live.summary || null : null,
            resolvedAt: visible ? live.resolvedAt || null : null,
            visible
          }
        : null,
      // Other Jira work M4 found for this action (for example the blocker
      // itself, or an issue that already implements the check). Offered
      // for linking, so nobody creates a duplicate of existing work.
      relatedWork: item.work
        ? []
        : (m4Action?.trackedBy || [])
          .filter(work => work.source !== 'S1' && work.key)
          .slice(0, 3)
          .map(work => ({ key: work.key, status: work.status || null })),
      // M4 no longer proposes this action: its risk went away since the
      // plan was approved (for example a blocker was resolved).
      stillProposed: Boolean(m4Action),
      // Verification state from S2 (null when S2 is not active).
      verification: tracking?.actions?.[item.actionId]?.verification || null,
      origin: item.origin || 'approval',
      addedAt: item.addedAt || null
    };

  });

}


// ---------------------------------------------------------------------
// Risk coverage by the plan
// ---------------------------------------------------------------------

const COVERAGE_LABELS = {
  mitigated: 'Mitigation done, awaiting verification',
  'in-progress': 'Mitigation in progress',
  tracked: 'Tracked in Jira, not started',
  planned: 'Planned, not tracked in Jira',
  'covered-elsewhere': 'Covered by other completed work',
  accepted: 'Accepted without mitigation',
  'not-in-plan': 'Not in the approved plan'
};


// Order of the coverage list: what needs attention first.
const COVERAGE_ORDER = ['not-in-plan', 'accepted', 'planned', 'tracked', 'in-progress', 'covered-elsewhere', 'mitigated'];


export function buildRiskCoverage({ m4, items }) {

  const itemsByAction = new Map(items.map(item => [item.actionId, item]));

  const severityRank = severity => {
    const index = SEVERITY_ORDER.indexOf(severity);
    return index === -1 ? SEVERITY_ORDER.length : index;
  };

  return (m4?.data?.risks || []).map(risk => {

    const related = [...new Set([
      ...(risk.actionIds || []),
      ...items.filter(item => item.riskIds.includes(risk.id)).map(item => item.actionId)
    ])]
      .map(id => itemsByAction.get(id))
      .filter(Boolean);

    const planned = related.filter(item => item.decision === DECISIONS.PLANNED);

    let coverage;

    if (planned.some(item => item.status === ITEM_STATUS.DONE)) coverage = 'mitigated';
    else if (risk.status === 'addressed') coverage = 'covered-elsewhere';
    else if (planned.some(item => item.status === ITEM_STATUS.IN_PROGRESS)) coverage = 'in-progress';
    else if (planned.some(item => item.status === ITEM_STATUS.TODO)) coverage = 'tracked';
    else if (planned.length > 0) coverage = 'planned';
    else if (related.length > 0) coverage = 'accepted';
    else coverage = 'not-in-plan';

    return {
      riskId: risk.id,
      title: risk.title,
      severity: risk.severity,
      source: risk.source,
      entityIds: risk.entityIds || [],
      coverage,
      coverageLabel: COVERAGE_LABELS[coverage],
      actionIds: related.map(item => item.actionId),
      plannedActions: planned.length,
      doneActions: planned.filter(item => item.status === ITEM_STATUS.DONE).length,
      dropReasons: related.filter(item => item.decision === DECISIONS.DROPPED).map(item => item.dropReason)
    };

  }).sort((left, right) =>
    COVERAGE_ORDER.indexOf(left.coverage) - COVERAGE_ORDER.indexOf(right.coverage) ||
    severityRank(left.severity) - severityRank(right.severity)
  );

}


// ---------------------------------------------------------------------
// Drift since approval
// ---------------------------------------------------------------------

export function buildDrift({ m4, record, items }) {

  const inPlan = new Set((record?.items || []).map(item => item.actionId));

  const newActions = (m4?.data?.actions || [])
    .filter(action => action.status !== 'done' && !inPlan.has(action.id))
    .map(action => ({
      actionId: action.id,
      title: action.title,
      priority: action.priority?.level || null,
      phase: action.phase || null,
      mustDo: action.priority?.level === 'P1' && action.phase === 'before-release'
    }));

  const noLongerNeeded = items
    .filter(item => !item.stillProposed && item.decision === DECISIONS.PLANNED && item.status !== ITEM_STATUS.DONE)
    .map(item => ({ actionId: item.actionId, title: item.title, workKey: item.work?.issueKey || null }));

  return { newActions, noLongerNeeded };

}


// ---------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------

export function summarizeItems(items) {

  const planned = items.filter(item => item.decision === DECISIONS.PLANNED);

  // Items M4 no longer proposes and nobody started are left out of the
  // progress measure: there is nothing left to do for them.
  const relevant = planned.filter(item => item.stillProposed || item.status !== ITEM_STATUS.NOT_TRACKED);

  const by = status => planned.filter(item => item.status === status).length;

  const mustDo = relevant.filter(item => item.mustDo);

  return {
    planned: planned.length,
    dropped: items.length - planned.length,
    notTracked: by(ITEM_STATUS.NOT_TRACKED),
    todo: by(ITEM_STATUS.TODO),
    inProgress: by(ITEM_STATUS.IN_PROGRESS),
    done: by(ITEM_STATUS.DONE),
    unavailable: by(ITEM_STATUS.UNAVAILABLE),
    tracked: planned.filter(item => item.work).length,
    overdue: planned.filter(item => item.overdue).length,
    unowned: planned.filter(item => OPEN_STATUSES.has(item.status) && !item.owner).length,
    mustDoTotal: mustDo.length,
    mustDoOpen: mustDo.filter(item => item.status !== ITEM_STATUS.DONE).length,
    verificationActive: planned.some(item => item.verification),
    verified: planned.filter(item => item.status === ITEM_STATUS.DONE && item.verification?.state === 'verified').length,
    needsReassessment: planned.filter(item => ['failed', 'closed-without-fix'].includes(item.verification?.state)).length,
    progressTotal: relevant.length,
    progressDone: relevant.filter(item => item.status === ITEM_STATUS.DONE).length,
    progressPercent: relevant.length === 0
      ? 100
      : Math.round((relevant.filter(item => item.status === ITEM_STATUS.DONE).length / relevant.length) * 100)
  };

}


export function planStage(counts) {

  if (counts.progressTotal > 0 && counts.progressDone === counts.progressTotal) {
    return counts.verificationActive && counts.verified >= counts.progressDone
      ? PLAN_STAGES.VERIFIED
      : PLAN_STAGES.AWAITING_VERIFICATION;
  }

  if (counts.tracked === 0) return PLAN_STAGES.APPROVED;

  return PLAN_STAGES.IN_PROGRESS;

}


function buildHeadline({ stage, counts, drift }) {

  if (stage === PLAN_STAGES.VERIFIED) {
    return `All ${count(counts.progressTotal, 'planned action')} are done and verified.`;
  }

  if (stage === PLAN_STAGES.AWAITING_VERIFICATION) {
    return `All ${count(counts.progressTotal, 'planned action')} are done. Verify the outcomes before release.`;
  }

  const parts = [`${counts.progressDone} of ${count(counts.progressTotal, 'planned action')} done`];

  if (counts.needsReassessment > 0) parts.push(`${counts.needsReassessment} failed verification`);

  if (counts.mustDoOpen > 0) parts.push(`${counts.mustDoOpen} must-do before release still open`);

  if (counts.overdue > 0) parts.push(`${counts.overdue} overdue`);

  if (counts.notTracked > 0) parts.push(`${counts.notTracked} not tracked in Jira`);

  if (drift.newActions.length > 0) parts.push(`${count(drift.newActions.length, 'new action')} proposed since approval`);

  return `${parts.join(', ')}.`;

}


// ---------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------

function buildFindings({ items, coverage, drift, stage, counts }) {

  const findings = [];

  const add = finding => {
    if (findings.length < LIMITS.maxFindings && !findings.some(existing => existing.id === finding.id)) {
      findings.push({ evidenceRefs: [], ...finding });
    }
  };

  for (const item of items.filter(entry => entry.overdue)) {
    add({
      id: `S1:overdue:${item.actionId}`,
      category: 'overdue',
      title: `Overdue: ${item.title}`,
      severity: item.mustDo ? 'high' : 'medium',
      description: `Due ${item.dueDate}${item.work ? `, tracked as ${item.work.issueKey} (${item.work.jiraStatus || item.statusLabel})` : ', not tracked in Jira'}.`,
      recommendation: item.owner ? `Check in with ${item.owner.displayName || 'the owner'} or move the due date.` : 'Assign an owner and agree a new due date.',
      actionId: item.actionId,
      evidenceRefs: [`S1:evidence:item:${item.actionId}`]
    });
  }

  const untrackedMustDo = items.filter(item => item.mustDo && item.status === ITEM_STATUS.NOT_TRACKED && item.stillProposed);

  if (untrackedMustDo.length > 0) {
    add({
      id: 'S1:untracked-must-do',
      category: 'untracked',
      title: `${count(untrackedMustDo.length, 'must-do action')} before release ${untrackedMustDo.length === 1 ? 'is' : 'are'} not tracked in Jira`,
      severity: 'high',
      description: untrackedMustDo.map(item => item.title).join('; '),
      recommendation: 'Create Jira work for them, or link existing issues, so they have an owner and a status.',
      actionIds: untrackedMustDo.map(item => item.actionId),
      evidenceRefs: untrackedMustDo.map(item => `S1:evidence:item:${item.actionId}`)
    });
  }

  const unowned = items.filter(item => item.decision === DECISIONS.PLANNED && OPEN_STATUSES.has(item.status) && !item.owner);

  if (unowned.length > 0) {
    add({
      id: 'S1:unowned',
      category: 'unowned',
      title: `${count(unowned.length, 'planned action')} ${unowned.length === 1 ? 'has' : 'have'} no owner`,
      severity: unowned.some(item => item.mustDo) ? 'medium' : 'low',
      description: unowned.map(item => item.title).join('; '),
      recommendation: 'Assign an owner to each action.',
      actionIds: unowned.map(item => item.actionId),
      evidenceRefs: unowned.map(item => `S1:evidence:item:${item.actionId}`)
    });
  }

  const unavailable = items.filter(item => item.status === ITEM_STATUS.UNAVAILABLE);

  if (unavailable.length > 0) {
    add({
      id: 'S1:work-unavailable',
      category: 'unavailable',
      title: `${count(unavailable.length, 'tracked issue')} cannot be read`,
      severity: 'unknown',
      description: `${unavailable.map(item => item.work.issueKey).join(', ')} ${unavailable.length === 1 ? 'was' : 'were'} deleted or you cannot see ${unavailable.length === 1 ? 'it' : 'them'}, so ${unavailable.length === 1 ? 'it is' : 'they are'} not counted as done.`,
      recommendation: 'Unlink the issue and create or link the work again.',
      actionIds: unavailable.map(item => item.actionId),
      evidenceRefs: unavailable.map(item => `S1:evidence:item:${item.actionId}`)
    });
  }

  for (const risk of coverage.filter(entry => entry.coverage === 'accepted')) {
    add({
      id: `S1:accepted:${risk.riskId}`,
      category: 'accepted-risk',
      title: `Accepted without mitigation: ${risk.title}`,
      severity: ['critical', 'high'].includes(risk.severity) ? risk.severity : 'medium',
      description: `Every action for this risk was dropped${risk.dropReasons.length ? ` (${risk.dropReasons.filter(Boolean).join('; ')})` : ''}. The risk remains open for the release decision.`,
      recommendation: 'Make sure the release approver sees and accepts this risk.',
      riskId: risk.riskId,
      evidenceRefs: risk.actionIds.map(id => `S1:evidence:item:${id}`)
    });
  }

  if (drift.newActions.length > 0) {
    add({
      id: 'S1:drift:new-actions',
      category: 'plan-drift',
      title: `${count(drift.newActions.length, 'new action')} proposed since the plan was approved`,
      severity: drift.newActions.some(action => action.mustDo) ? 'high' : 'medium',
      description: drift.newActions.map(action => action.title).join('; '),
      recommendation: 'Review them and add them to the plan, or drop them with a reason.',
      actionIds: drift.newActions.map(action => action.actionId)
    });
  }

  if (drift.noLongerNeeded.length > 0) {
    add({
      id: 'S1:drift:no-longer-needed',
      category: 'plan-drift',
      title: `${count(drift.noLongerNeeded.length, 'approved action')} no longer needed`,
      severity: 'informational',
      description: `The risk behind ${drift.noLongerNeeded.map(item => item.title).join('; ')} is no longer found in the current context.`,
      recommendation: 'Confirm and close the related work, or keep it if it is still useful.',
      actionIds: drift.noLongerNeeded.map(item => item.actionId)
    });
  }

  const reassess = items.filter(item => ['failed', 'closed-without-fix'].includes(item.verification?.state));

  if (reassess.length > 0) {
    add({
      id: 'S1:reassess',
      category: 'verification',
      title: `${count(reassess.length, 'action')} did not pass verification`,
      severity: 'high',
      description: reassess.map(item => `${item.title}: ${item.verification.reason || item.verification.label}`).join(' '),
      recommendation: 'Reassess the plan: track follow-up work for the action, or drop it with a reason and accept the risk.',
      actionIds: reassess.map(item => item.actionId)
    });
  }

  if (stage === PLAN_STAGES.VERIFIED) {
    add({
      id: 'S1:verified',
      category: 'verification',
      title: 'All planned mitigation work is done and verified',
      severity: 'informational',
      description: `${count(counts.progressDone, 'action')} done and verified with proof.`,
      recommendation: 'Review the release verdict and record the release decision.'
    });
  }

  if (stage === PLAN_STAGES.AWAITING_VERIFICATION) {
    add({
      id: 'S1:awaiting-verification',
      category: 'verification',
      title: 'All planned mitigation work is done',
      severity: 'informational',
      description: `${count(counts.progressDone, 'action')} done. A finished task does not prove the risk is resolved; verify each outcome against its definition of done.`,
      recommendation: 'Verify the outcomes before approving the release.'
    });
  }

  return findings;

}


// ---------------------------------------------------------------------
// Graph overlay: mitigation status on the risky entities
// ---------------------------------------------------------------------

function nodeStatus(entries, itemsByAction) {

  const actionIds = [...new Set(entries.flatMap(entry => entry.actionIds))];

  // Release-wide containment (staged rollout, rollback, monitoring) is
  // not specific to one entity, so it is not counted on it (as in M4).
  const planned = actionIds
    .map(id => itemsByAction.get(id))
    .filter(item => item && item.decision === DECISIONS.PLANNED && item.type !== 'rollout' && item.type !== 'monitoring');

  const done = planned.filter(item => item.status === ITEM_STATUS.DONE).length;

  if (entries.some(entry => entry.coverage === 'not-in-plan')) {
    return { tone: 'high', label: 'Not in plan' };
  }

  if (planned.some(item => item.overdue)) return { tone: 'high', label: `Overdue · ${done}/${planned.length} done` };

  if (entries.every(entry => entry.coverage === 'accepted')) return { tone: 'critical', label: 'Accepted risk' };

  if (planned.some(item => ['failed', 'closed-without-fix'].includes(item.verification?.state))) {
    return { tone: 'high', label: 'Verification failed' };
  }

  if (planned.length > 0 && done === planned.length) {
    return planned.every(item => item.verification?.state === 'verified')
      ? { tone: 'passed', label: 'Done · verified' }
      : { tone: 'low', label: 'Done · verify' };
  }

  if (planned.length > 0 && planned.every(item => item.status === ITEM_STATUS.NOT_TRACKED)) {
    return { tone: 'unknown', label: `Not tracked · ${planned.length} planned` };
  }

  if (entries.every(entry => ['mitigated', 'covered-elsewhere'].includes(entry.coverage))) {
    return { tone: 'low', label: 'Covered · verify' };
  }

  return { tone: 'medium', label: `${done}/${planned.length} done` };

}


export function buildGraphOverlay({ m4, coverage, items, rootNodeId, stage, counts }) {

  const overlay = { highlightedNodeIds: [], highlightedEdgeIds: [], annotations: [] };

  const m4Overlay = m4?.graphOverlay || {};

  const coverageByRisk = new Map(coverage.map(entry => [entry.riskId, entry]));

  const itemsByAction = new Map(items.map(item => [item.actionId, item]));

  for (const annotation of m4Overlay.annotations || []) {

    if (annotation.kind !== 'mitigation') continue;

    const entries = (annotation.riskIds || []).map(id => coverageByRisk.get(id)).filter(Boolean);

    if (entries.length === 0) continue;

    const status = nodeStatus(entries, itemsByAction);

    overlay.annotations.push({
      targetType: 'node',
      targetId: annotation.nodeId,
      nodeId: annotation.nodeId,
      kind: 'mitigation-status',
      tone: status.tone,
      severity: worstSeverity(entries.map(entry => entry.severity)) || 'unknown',
      label: status.label,
      riskIds: entries.map(entry => entry.riskId),
      riskTitles: entries.map(entry => entry.title).slice(0, 3),
      actionIds: [...new Set(entries.flatMap(entry => entry.actionIds))]
    });

  }

  if (rootNodeId) {
    overlay.annotations.push({
      targetType: 'node',
      targetId: rootNodeId,
      nodeId: rootNodeId,
      kind: 'mitigation-plan-status',
      tone: stage === PLAN_STAGES.VERIFIED ? 'passed' : stage === PLAN_STAGES.AWAITING_VERIFICATION ? 'low' : counts.mustDoOpen > 0 ? 'high' : 'medium',
      severity: 'informational',
      label: `${counts.progressDone}/${counts.progressTotal} done`
    });
  }

  const annotated = new Set(overlay.annotations.map(annotation => annotation.nodeId));

  overlay.highlightedNodeIds = (m4Overlay.highlightedNodeIds || []).filter(id => annotated.has(id) || id === rootNodeId);

  const highlighted = new Set(overlay.highlightedNodeIds);

  overlay.highlightedEdgeIds = (m4Overlay.highlightedEdgeIds || []).filter(Boolean);

  // Keep only edges whose ends are still highlighted when edge ends are
  // known from the snapshot graph (checked by the caller); M4 already
  // limited them to edges between its highlighted entities.
  return { overlay, highlighted };

}


// ---------------------------------------------------------------------
// Evidence: the approved plan and its action records
// ---------------------------------------------------------------------

function buildEvidence({ record, items }) {

  const evidence = [{
    id: 'S1:evidence:approval',
    type: 'approved-plan',
    title: 'Approved mitigation plan',
    planId: record.planId,
    approvedBy: record.approvedBy,
    approvedAt: record.approvedAt,
    source: record.source,
    revision: record.revision
  }];

  const historyByAction = new Map();

  for (const entry of record.history || []) {
    if (!entry.actionId) continue;
    if (!historyByAction.has(entry.actionId)) historyByAction.set(entry.actionId, []);
    historyByAction.get(entry.actionId).push(entry);
  }

  for (const item of items) {
    evidence.push({
      id: `S1:evidence:item:${item.actionId}`,
      type: 'action-record',
      title: item.title,
      actionId: item.actionId,
      status: item.status,
      decision: item.decision,
      dropReason: item.dropReason,
      owner: item.owner,
      dueDate: item.dueDate,
      completionCriteria: item.completionCriteria,
      expectedEvidence: item.expectedEvidence,
      work: item.work,
      history: (historyByAction.get(item.actionId) || []).slice(-10)
    });
  }

  return evidence;

}


function notExecuted(snapshotId, code, message, startedAt) {

  return createModuleResult({
    module: MITIGATION_MODULE_ID,
    snapshotId,
    status: MODULE_STATUS.NOT_EXECUTED,
    summary: { headline: message, stage: null },
    limitations: [limitation(code, message)],
    metadata: { analysisVersion: MITIGATION_VERSION, ruleSet: MITIGATION_RULE_SET, durationMs: Date.now() - startedAt }
  });

}


/**
 * Runs S1 — Mitigation Management.
 *
 * @param {object} params
 * @param {object} params.snapshot      M0 snapshot (read only; root node).
 * @param {string} params.snapshotId    Snapshot identity.
 * @param {object} params.dependencies  { M4 } (required).
 * @param {object} params.workflow      { S1: { record, work, now, warnings } }.
 */
export function analyzeMitigationManagement({
  snapshot,
  snapshotId,
  dependencies = {},
  workflow = null,
  metadata = {}
} = {}) {

  const startedAt = Date.now();

  if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
    throw new Error('A valid context snapshot ID is required for Mitigation Management.');
  }

  const m4 = dependencies.M4 || null;

  const state = workflow?.S1 || null;

  const record = state?.record || null;

  if (!record) {
    return notExecuted(
      snapshotId,
      'PREREQUISITES_REQUIRED',
      'No mitigation plan has been approved for this change yet. Review the proposed plan and approve it to start tracking.',
      startedAt
    );
  }

  if (!isUsable(m4)) {
    return notExecuted(
      snapshotId,
      'DEPENDENCY_UNAVAILABLE',
      'The remediation plan is unavailable, so the approved plan cannot be compared with the current risks.',
      startedAt
    );
  }


  const items = buildTrackerItems({ record, work: state.work || {}, m4, nowIso: state.now, tracking: state.tracking });

  const coverage = buildRiskCoverage({ m4, items });

  const drift = buildDrift({ m4, record, items });

  const counts = summarizeItems(items);

  const stage = planStage(counts);

  const headline = buildHeadline({ stage, counts, drift });

  const rootNodeId = snapshot?.graph?.rootId || m4.data?.change?.nodeId || null;

  const { overlay } = buildGraphOverlay({ m4, coverage, items, rootNodeId, stage, counts });

  const graphNodes = new Set((snapshot?.graph?.nodes || []).map(node => node.id));

  const edges = new Map((snapshot?.graph?.edges || []).map(edge => [edge.id, edge]));

  const highlighted = new Set(overlay.highlightedNodeIds);

  overlay.highlightedEdgeIds = overlay.highlightedEdgeIds.filter(id => {
    const edge = edges.get(id);
    return edge && highlighted.has(edge.source) && highlighted.has(edge.target);
  });

  if (graphNodes.size > 0) {
    overlay.highlightedNodeIds = overlay.highlightedNodeIds.filter(id => graphNodes.has(id));
    overlay.annotations = overlay.annotations.filter(annotation => graphNodes.has(annotation.nodeId));
  }


  // Verification queue for S2: done work with the definition of done and
  // the evidence to check.
  const verificationQueue = items
    .filter(item => item.status === ITEM_STATUS.DONE)
    .map(item => ({
      actionId: item.actionId,
      title: item.title,
      riskIds: item.riskIds,
      completionCriteria: item.completionCriteria,
      expectedEvidence: item.expectedEvidence,
      workKey: item.work?.issueKey || null,
      completedAt: item.work?.resolvedAt || null,
      verification: item.verification?.state || 'pending'
    }));


  const limitations = [];

  for (const warning of state.warnings || []) {
    limitations.push(limitation(warning.code, warning.message, ['items']));
  }

  if (record.source?.truncated) {
    limitations.push(limitation(
      'PLAN_TRUNCATED',
      `Only the first ${LIMITS.maxItems} actions of the proposed plan were approved into the tracker.`,
      ['items']
    ));
  }

  limitations.push(limitation(
    'COMPLETION_IS_NOT_VERIFICATION',
    'Done means the Jira work is in a done status. Whether it actually mitigated the risk is verified separately before release.',
    ['items', 'verificationQueue']
  ));


  const findings = buildFindings({ items, coverage, drift, stage, counts });

  const coverageCounts = coverage.reduce((totals, entry) => {
    totals[entry.coverage] = (totals[entry.coverage] || 0) + 1;
    return totals;
  }, {});


  return createModuleResult({

    module: MITIGATION_MODULE_ID,

    snapshotId,

    status: (state.warnings || []).length > 0 || m4.status === 'partial'
      ? MODULE_STATUS.PARTIAL
      : MODULE_STATUS.COMPLETED,

    summary: {
      headline,
      stage,
      stageLabel: PLAN_STAGE_LABELS[stage],
      planId: record.planId,
      approvedAt: record.approvedAt,
      approvedBy: record.approvedBy,
      counts,
      riskCoverage: { total: coverage.length, ...coverageCounts },
      drift: { newActions: drift.newActions.length, noLongerNeeded: drift.noLongerNeeded.length },
      nextActions: items
        .filter(item => item.decision === DECISIONS.PLANNED && item.stillProposed && OPEN_STATUSES.has(item.status))
        .sort((left, right) => Number(right.overdue) - Number(left.overdue) || Number(right.mustDo) - Number(left.mustDo) || left.order - right.order)
        .slice(0, 3)
        .map(item => item.title)
    },

    findings,

    graphOverlay: overlay,

    evidence: buildEvidence({ record, items }),

    limitations,

    data: {
      plan: {
        planId: record.planId,
        revision: record.revision,
        approvedBy: record.approvedBy,
        approvedAt: record.approvedAt,
        source: record.source,
        stage
      },
      items,
      riskCoverage: coverage,
      drift,
      verificationQueue,
      history: (record.history || []).slice(-20).reverse()
    },

    metadata: {
      analysisVersion: MITIGATION_VERSION,
      ruleSet: MITIGATION_RULE_SET,
      durationMs: Date.now() - startedAt,
      ...metadata
    }

  });

}
