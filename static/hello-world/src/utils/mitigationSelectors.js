/**
 * Presentation helpers for S1 — Mitigation Management.
 *
 * The plan, its status and every count come from the backend (S1 result
 * and the M4 draft it was approved from). These helpers only shape them
 * for the panel and check the review form before it is sent. Pure
 * functions (no React), so they can be unit-tested with Node.
 */

import { priorityLabelFor } from './remediationSelectors.js';


export const ITEM_STATUS_LABELS = {
  'not-tracked': 'Not tracked in Jira',
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done, to verify',
  unavailable: 'Jira issue not visible',
  dropped: 'Dropped'
};

export const ITEM_STATUS_TONE = {
  'not-tracked': 'neutral',
  todo: 'neutral',
  'in-progress': 'warning',
  done: 'success',
  unavailable: 'warning',
  dropped: 'muted'
};

export const STAGE_TONE = {
  approved: 'neutral',
  'in-progress': 'warning',
  'awaiting-verification': 'warning',
  verified: 'success'
};

// Verification state from S2, shown on a done action instead of "Done,
// to verify".
const VERIFICATION_STATUS = {
  verified: { label: 'Done · verified', tone: 'success' },
  ready: { label: 'Done, to verify', tone: 'warning' },
  stale: { label: 'Done · verify again', tone: 'warning' },
  failed: { label: 'Verification failed', tone: 'danger' },
  'closed-without-fix': { label: 'Closed without a fix', tone: 'danger' }
};

export const COVERAGE_TONE = {
  mitigated: 'success',
  'covered-elsewhere': 'success',
  'in-progress': 'warning',
  tracked: 'neutral',
  planned: 'neutral',
  accepted: 'danger',
  'not-in-plan': 'danger'
};

const HISTORY_LABELS = {
  approved: 'Plan approved',
  added: 'Action added',
  dropped: 'Action dropped',
  restored: 'Action restored',
  'owner-changed': 'Owner changed',
  'due-date-changed': 'Due date changed',
  'criteria-changed': 'Definition of done changed',
  created: 'Jira work created',
  linked: 'Jira issue linked',
  unlinked: 'Jira issue unlinked'
};


function plural(count, word, many = `${word}s`) {

  return `${count} ${count === 1 ? word : many}`;

}


function priorityLabel(item) {

  return priorityLabelFor({ priority: { level: item.priority }, phase: item.phase });

}


export function historyLabel(entry) {

  return HISTORY_LABELS[entry?.event] || entry?.event || 'Change';

}


export function isMustDo(action) {

  const level = action?.priority?.level ?? action?.priority;

  return level === 'P1' && action?.phase === 'before-release';

}


/**
 * Actions of the M4 draft an engineer reviews before approval: every open
 * action, in M4's order.
 */
export function selectReviewActions(remediationResult) {

  const risks = new Map((remediationResult?.data?.risks || []).map(risk => [risk.id, risk]));

  return (remediationResult?.data?.actions || [])
    .filter(action => action.status !== 'done')
    .map(action => ({
      id: action.id,
      title: action.title,
      why: (action.mitigates || []).map(id => risks.get(id)?.title).filter(Boolean).slice(0, 2).join('; ') || action.description || '',
      priorityLabel: priorityLabelFor(action),
      level: action.priority?.level,
      phase: action.phase,
      mustDo: isMustDo(action),
      suggestedOwner: action.owner?.accountId ? { accountId: action.owner.accountId, displayName: action.owner.displayName || null } : null,
      completionCriteria: action.completionCriteria || '',
      status: action.status
    }));

}


/**
 * Starting values of the review form: every action included, with M4's
 * suggested owner and definition of done.
 */
export function initialReviewEdits(actions) {

  return Object.fromEntries(actions.map(action => [action.id, {
    include: true,
    dropReason: '',
    owner: action.suggestedOwner,
    dueDate: '',
    completionCriteria: action.completionCriteria
  }]));

}


/**
 * Checks the review form. Returns { valid, errors: { [actionId]: message },
 * included, dropped } using the same rules the backend enforces.
 */
export function validateReview(actions, edits) {

  const errors = {};

  let included = 0;

  let dropped = 0;

  for (const action of actions) {

    const edit = edits?.[action.id] || {};

    if (edit.include === false) {
      dropped += 1;
      if (!String(edit.dropReason || '').trim()) {
        errors[action.id] = 'Say why this action will not be done. Dropping it does not resolve the risk.';
      }
    } else {
      included += 1;
      if (!String(edit.completionCriteria || '').trim()) {
        errors[action.id] = 'Every planned action needs a definition of done.';
      }
      if (edit.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(edit.dueDate)) {
        errors[action.id] = 'Use a valid due date.';
      }
    }

  }

  if (actions.length > 0 && included === 0) {
    errors._plan = 'Keep at least one action in the plan.';
  }

  return { valid: Object.keys(errors).length === 0, errors, included, dropped };

}


/**
 * Converts the review form into the payload the backend expects (only
 * what differs from M4's proposal is sent).
 */
export function reviewPayload(actions, edits) {

  const payload = {};

  for (const action of actions) {

    const edit = edits?.[action.id] || {};

    const entry = {};

    if (edit.include === false) {
      entry.include = false;
      entry.dropReason = String(edit.dropReason || '').trim();
    } else {
      if ((edit.owner?.accountId || null) !== (action.suggestedOwner?.accountId || null)) entry.owner = edit.owner || null;
      if (edit.dueDate) entry.dueDate = edit.dueDate;
      if (String(edit.completionCriteria || '').trim() !== String(action.completionCriteria || '').trim()) {
        entry.completionCriteria = String(edit.completionCriteria || '').trim();
      }
    }

    if (Object.keys(entry).length > 0) payload[action.id] = entry;

  }

  return payload;

}


function chip(id, label, tone) {

  return { id, label, tone };

}


/**
 * Model of the Overview "Mitigation plan" card and the tracker.
 *
 * @param {object} mitigation  { status, result (S1), access, error }
 * @param {object} remediation { status, result (M4) }
 */
export function selectMitigationTracker(mitigation, remediation) {

  const status = mitigation?.status;

  if (status === 'idle' || status === 'loading' || remediation?.status === 'loading' || remediation?.status === 'idle') {
    return { status: 'loading', message: 'Loading the mitigation plan…' };
  }

  if (remediation?.status !== 'ready') {
    return { status: 'unavailable', message: remediation?.error || 'The mitigation plan is unavailable for the current snapshot.' };
  }

  const access = mitigation?.access || {};

  const result = mitigation?.result;

  const approved = result && (result.status === 'completed' || result.status === 'partial');

  if (!approved) {

    const actions = selectReviewActions(remediation.result);

    if (actions.length === 0) {
      return { status: 'nothing-to-plan', access, message: 'There are no open mitigation actions, so there is no plan to approve.' };
    }

    const mustDo = actions.filter(action => action.mustDo).length;

    return {
      status: 'not-approved',
      access,
      planId: remediation.result?.data?.mitigationPlan?.id || null,
      // Approval recomputes the plan for exactly the snapshot reviewed.
      snapshotId: remediation.result?.snapshotId || null,
      actions,
      message: `${plural(actions.length, 'proposed action')}${mustDo ? `, ${mustDo} must be done before release` : ''}. Review owners, due dates and definitions of done, then approve to track them in Jira.`
    };

  }

  const summary = result.summary || {};

  const counts = summary.counts || {};

  const data = result.data || {};

  const items = (data.items || []).map(item => {
    const verified = item.status === 'done' ? VERIFICATION_STATUS[item.verification?.state] : null;
    return {
    ...item,
    priorityLabel: priorityLabel(item),
    statusLabel: verified?.label || ITEM_STATUS_LABELS[item.status] || item.status,
    statusTone: item.overdue ? 'danger' : verified?.tone || ITEM_STATUS_TONE[item.status] || 'neutral',
    canCreate: item.decision === 'planned' && !item.work,
    ownerName: item.owner?.displayName || null,
    // Failed verification: the action needs follow-up work or a drop.
    needsReassessment: ['failed', 'closed-without-fix'].includes(item.verification?.state)
    };
  });

  const chips = [];

  if (counts.needsReassessment) chips.push(chip('reassess', `${counts.needsReassessment} failed verification`, 'danger'));

  if (counts.mustDoOpen) chips.push(chip('must-do', `${counts.mustDoOpen} must-do open`, 'danger'));

  if (counts.overdue) chips.push(chip('overdue', `${counts.overdue} overdue`, 'danger'));

  if (counts.notTracked) chips.push(chip('not-tracked', `${counts.notTracked} not in Jira`, 'warning'));

  if (counts.unowned) chips.push(chip('unowned', `${counts.unowned} without owner`, 'warning'));

  if (counts.unavailable) chips.push(chip('unavailable', `${counts.unavailable} not visible`, 'warning'));

  if (summary.riskCoverage?.accepted) chips.push(chip('accepted', `${plural(summary.riskCoverage.accepted, 'risk')} accepted`, 'danger'));

  if (counts.dropped) chips.push(chip('dropped', `${counts.dropped} dropped`, 'muted'));

  const untracked = items.filter(item => item.canCreate && item.stillProposed);

  return {
    status: 'approved',
    access,
    planId: data.plan?.planId || summary.planId,
    snapshotId: remediation.result?.snapshotId || null,
    revision: data.plan?.revision ?? 0,
    stage: summary.stage,
    stageLabel: summary.stageLabel,
    stageTone: STAGE_TONE[summary.stage] || 'neutral',
    headline: summary.headline,
    approvedAt: summary.approvedAt,
    progressDone: counts.progressDone ?? 0,
    progressTotal: counts.progressTotal ?? 0,
    progressPercent: counts.progressPercent ?? 0,
    chips,
    items,
    untrackedActionIds: untracked.map(item => item.actionId),
    newActions: data.drift?.newActions || [],
    noLongerNeeded: data.drift?.noLongerNeeded || [],
    riskCoverage: (data.riskCoverage || []).map(risk => ({ ...risk, tone: COVERAGE_TONE[risk.coverage] || 'neutral' })),
    history: data.history || [],
    findings: result.findings || [],
    limitations: result.limitations || [],
    partial: result.status === 'partial'
  };

}


/**
 * Subtitle of the Evidence category.
 */
export function describeMitigation(mitigation, remediation) {

  const model = selectMitigationTracker(mitigation, remediation);

  if (model.status === 'loading') return 'Loading…';

  if (model.status === 'unavailable') return 'Unavailable';

  if (model.status === 'nothing-to-plan') return 'No open actions';

  if (model.status === 'not-approved') return 'Plan not approved yet';

  return `${model.stageLabel} · ${model.progressDone} of ${model.progressTotal} done`;

}


/**
 * Graph overlay of the "Mitigation Tracker" view.
 */
export function selectMitigationStatusOverlay(result) {

  const overlay = result?.graphOverlay;

  if (!overlay || !Array.isArray(overlay.highlightedNodeIds) || overlay.highlightedNodeIds.length === 0) {
    return null;
  }

  return {
    highlightedNodeIds: overlay.highlightedNodeIds,
    highlightedEdgeIds: overlay.highlightedEdgeIds || [],
    annotations: (overlay.annotations || []).map(annotation => ({
      ...annotation,
      nodeId: annotation.nodeId || annotation.targetId
    }))
  };

}


/**
 * Plain message for a failed plan operation.
 */
export function operationMessage(response) {

  if (response?.success) return null;

  return response?.error?.message || 'The mitigation plan could not be updated. Try again.';

}


/**
 * Summary of a create-work response for the confirmation banner.
 */
export function describeCreateResult(response) {

  if (!response?.success) return operationMessage(response);

  const created = response.created || [];

  const reused = response.reused || [];

  const failed = response.failed || [];

  const parts = [];

  if (created.length) parts.push(`Created ${created.map(entry => entry.issueKey).join(', ')}.`);

  if (reused.length) parts.push(`Reattached ${reused.map(entry => entry.issueKey).join(', ')} created earlier.`);

  if (failed.length) parts.push(`${plural(failed.length, 'action')} could not be created: ${failed.map(entry => `${entry.title} (${entry.message})`).join('; ')}.`);

  if (parts.length === 0) parts.push('Nothing to create: every planned action is already tracked.');

  return [...parts, ...(response.notes || [])].join(' ');

}
