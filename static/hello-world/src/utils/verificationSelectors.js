/**
 * Presentation helpers for S2 — Verification Engine.
 *
 * Every state, reason and count comes from the S2 result. These helpers
 * only shape it for the panel and check the verification form before it
 * is sent. Pure functions (no React), so they can be unit-tested with
 * Node.
 */


export const STATE_TONE = {
  'not-ready': 'neutral',
  ready: 'warning',
  verified: 'success',
  failed: 'danger',
  'closed-without-fix': 'danger',
  stale: 'warning',
  unavailable: 'warning'
};

export const STAGE_TONE = {
  'nothing-to-verify': 'neutral',
  'waiting-for-work': 'neutral',
  verifying: 'warning',
  'needs-reassessment': 'danger',
  verified: 'success'
};

export const RISK_TONE = {
  verified: 'success',
  'awaiting-verification': 'warning',
  'in-progress': 'neutral',
  reassess: 'danger',
  accepted: 'danger',
  'covered-elsewhere': 'neutral',
  unresolved: 'danger'
};

export const PROOF_KINDS = [
  { id: 'jira', label: 'Jira issue', placeholder: 'QA-28' },
  { id: 'confluence', label: 'Confluence page', placeholder: 'Paste the page link' },
  { id: 'link', label: 'Link', placeholder: 'https://ci.example.com/run/123' }
];


function plural(count, word) {

  return `${count} ${word}${count === 1 ? '' : 's'}`;

}


function chip(id, label, tone) {

  return { id, label, tone };

}


const NO_ACCESS = { canVerify: false, checked: false };


/**
 * Groups shown in the card, in order: what needs a person now, what is
 * waiting for the work, what is verified.
 */
function groupOf(item) {

  if (item.needsReassessment || item.canVerify || item.state === 'unavailable') return 'attention';

  if (item.state === 'verified') return 'verified';

  return 'waiting';

}


export function selectVerification(verification, mitigation) {

  if (mitigation?.status === 'loading' || mitigation?.status === 'idle' || verification?.status === 'loading') {
    return { status: 'loading', message: 'Loading verification…' };
  }

  if (!mitigation?.result || !['completed', 'partial'].includes(mitigation.result.status)) {
    return { status: 'inactive', message: 'Verification starts once the mitigation plan is approved and its work is done.' };
  }

  const result = verification?.result;

  if (!result || !['completed', 'partial'].includes(result.status)) {
    return {
      status: 'unavailable',
      message: result?.summary?.headline || 'Verification is unavailable right now. Refresh to try again.'
    };
  }

  const summary = result.summary || {};

  const counts = summary.counts || {};

  const data = result.data || {};

  const access = { ...NO_ACCESS, ...(mitigation.access || {}) };

  const items = (data.items || []).map(item => ({
    ...item,
    tone: STATE_TONE[item.state] || 'neutral',
    group: groupOf(item),
    verifiedLine: item.current
      ? `${item.current.outcome === 'verified' ? 'Verified' : 'Failed'} by ${item.current.by?.displayName || 'a team member'} on ${new Date(item.current.at).toLocaleDateString()}`
      : null
  }));

  // Needs attention first (reassess, then must-do, then plan order).
  const rank = item => (item.needsReassessment ? 0 : item.mustDo ? 1 : 2);

  const attention = items
    .filter(item => item.group === 'attention')
    .sort((left, right) => rank(left) - rank(right) || left.order - right.order);

  const chips = [];

  if (counts.needsReassessment) chips.push(chip('reassess', `${counts.needsReassessment} need reassessment`, 'danger'));

  if (counts.mustDoAwaiting) chips.push(chip('must-do', `${counts.mustDoAwaiting} must-do awaiting verification`, 'danger'));

  const ready = (counts.ready || 0) + (counts.stale || 0);

  if (ready) chips.push(chip('ready', `${ready} ready to verify`, 'warning'));

  if (counts.unavailable) chips.push(chip('unavailable', `${counts.unavailable} not visible`, 'warning'));

  if (counts.selfVerified) chips.push(chip('self', `${counts.selfVerified} self-verified`, 'warning'));

  return {
    status: 'active',
    access,
    revision: data.revision ?? 0,
    stage: summary.stage,
    stageLabel: summary.stageLabel,
    stageTone: STAGE_TONE[summary.stage] || 'neutral',
    headline: summary.headline,
    verified: counts.verified || 0,
    total: counts.total || 0,
    progressPercent: counts.progressPercent ?? 0,
    chips,
    groups: [
      { id: 'attention', title: 'Needs attention', items: attention },
      { id: 'waiting', title: 'Waiting for the work', items: items.filter(item => item.group === 'waiting') },
      { id: 'verified', title: 'Verified', items: items.filter(item => item.group === 'verified') }
    ].filter(group => group.items.length > 0),
    items,
    risks: (data.risks || []).map(risk => ({ ...risk, tone: RISK_TONE[risk.status] || 'neutral' })),
    accepted: data.accepted || [],
    history: data.history || [],
    policy: data.policy || { minProofs: 1 },
    partial: result.status === 'partial',
    limitations: (result.limitations || []).map(item => item.message)
  };

}


export function describeVerification(verification, mitigation) {

  const model = selectVerification(verification, mitigation);

  if (model.status === 'loading') return 'Loading…';

  if (model.status === 'inactive') return 'Starts after plan approval';

  if (model.status === 'unavailable') return 'Unavailable';

  return `${model.stageLabel} · ${model.verified} of ${model.total} verified`;

}


export function selectVerificationOverlay(result) {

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


// ---------------------------------------------------------------------
// Verification form
// ---------------------------------------------------------------------

export function emptyDraft() {

  return {
    outcome: 'verified',
    criteriaConfirmed: false,
    attachmentIds: [],
    proofs: [],
    note: '',
    failureReason: ''
  };

}


export function draftProofs(draft) {

  return [
    ...draft.attachmentIds.map(id => ({ kind: 'attachment', ref: id })),
    ...draft.proofs.map(proof => ({ kind: proof.kind, ref: proof.ref, ...(proof.label ? { title: proof.label } : {}) }))
  ];

}


/**
 * Problems that stop the form from being sent (the server checks again).
 */
export function validateDraft(draft, { minProofs = 1 } = {}) {

  const errors = [];

  const proofs = draftProofs(draft);

  if (draft.outcome === 'verified') {
    if (!draft.criteriaConfirmed) errors.push('Confirm that the outcome meets the definition of done.');
    if (proofs.length < minProofs) errors.push('Add proof a reviewer can open.');
  } else if (draft.failureReason.trim().length < 3) {
    errors.push('Say what did not meet the definition of done.');
  }

  if (proofs.length > 8) errors.push('Add at most 8 proofs.');

  return errors;

}


export function draftPayload(draft, item, revision) {

  return {
    actionId: item.actionId,
    outcome: draft.outcome,
    criteriaConfirmed: draft.outcome === 'verified' ? draft.criteriaConfirmed : false,
    proofs: draftProofs(draft),
    note: draft.note.trim(),
    failureReason: draft.outcome === 'failed' ? draft.failureReason.trim() : '',
    revision
  };

}


export function operationMessage(response) {

  if (response?.success) return response.message || null;

  return response?.error?.message || 'The verification could not be recorded. Try again.';

}
