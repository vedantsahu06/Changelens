/**
 * Presentation helpers for S3 — Knowledge Retention.
 *
 * Every state, reason and count comes from the S3 result. These helpers
 * only shape it for the panel and check the retention form before it is
 * sent. Pure functions (no React), so they can be unit-tested with Node.
 */


export const STAGE_TONE = {
  'nothing-to-retain': 'neutral',
  'waiting-for-verified-outcomes': 'neutral',
  'ready-to-retain': 'warning',
  'partially-retained': 'warning',
  retained: 'success',
  'needs-review': 'danger'
};


export const RETENTION_TONE = {
  retained: 'success',
  'awaiting-retention': 'warning',
  withdrawn: 'neutral',
  outdated: 'warning',
  'needs-review': 'danger'
};


export const RETENTION_LABELS = {
  retained: 'Retained after sign-off',
  'awaiting-retention': 'Verified · waiting for sign-off',
  withdrawn: 'Withdrawn from retained knowledge',
  outdated: 'Verified again · re-retain after review',
  'needs-review': 'Retained outcome needs review'
};


const NO_ACCESS = { canRetain: false, checked: false };


function chip(id, label, tone) {

  return { id, label, tone };

}


function proofText(proof) {

  if (proof.hidden) return 'A proof you cannot open';

  if (proof.deleted) return `${proof.kindLabel || 'Proof'}: ${proof.title || 'file'} (removed since verification)`;

  const name = proof.kind === 'jira'
    ? `${proof.ref}${proof.title ? ` · ${proof.title}` : ''}`
    : (proof.title || proof.ref);

  return `${proof.kindLabel || 'Proof'}: ${name}${proof.detail ? ` (${proof.detail})` : ''}${proof.external ? ' · not checked by ChangeLens' : ''}`;

}


export function selectKnowledge(knowledge, mitigation) {

  if (mitigation?.status === 'loading' || mitigation?.status === 'idle' || knowledge?.status === 'loading') {
    return { status: 'loading', message: 'Loading retained knowledge…' };
  }

  if (!mitigation?.result || !['completed', 'partial'].includes(mitigation.result.status)) {
    return { status: 'inactive', message: 'Knowledge retention starts after a mitigation plan is approved and an outcome is verified.' };
  }

  const result = knowledge?.result;

  if (!result || !['completed', 'partial'].includes(result.status)) {
    if (result?.status === 'not_executed') {
      return {
        status: 'inactive',
        message: result?.summary?.headline || 'Knowledge retention starts once verified outcomes are available.'
      };
    }
    return {
      status: 'unavailable',
      message: result?.summary?.headline || 'Knowledge retention is unavailable right now. Refresh to try again.'
    };
  }

  const summary = result.summary || {};

  const counts = summary.counts || {};

  const data = result.data || {};

  const access = { ...NO_ACCESS, ...(mitigation.access || {}) };

  const items = (data.items || []).map(item => ({
    ...item,
    tone: RETENTION_TONE[item.retentionState] || 'neutral',
    stateLabel: RETENTION_LABELS[item.retentionState] || item.retentionState,
    verifiedLine: item.verification
      ? `Verified by ${item.verification.by?.displayName || 'a team member'} on ${new Date(item.verification.at).toLocaleDateString()}`
      : null,
    retainedLine: item.retained
      ? `Retained by ${item.retained.retainedBy?.displayName || 'a team member'} on ${new Date(item.retained.retainedAt).toLocaleDateString()}`
      : null,
    updatedLine: item.previousRetained
      ? `An earlier verification was retained by ${item.previousRetained.retainedBy?.displayName || 'a team member'} on ${new Date(item.previousRetained.retainedAt).toLocaleDateString()}`
      : null
  }));

  const pending = items.filter(item => item.retentionState !== 'retained');

  const retained = items.filter(item => item.retentionState === 'retained');

  const needsReview = (data.needsReview || []).map(entry => ({
    ...entry,
    tone: 'danger',
    stateLabel: 'Retained outcome needs review',
    retainedLine: entry.retainedAt
      ? `Retained by ${entry.retainedBy?.displayName || 'a team member'} on ${new Date(entry.retainedAt).toLocaleDateString()}`
      : null
  }));

  const outcomes = (data.outcomes || []).map(outcome => ({
    ...outcome,
    relevanceLabel: outcome.relevance?.sharedMechanismLabels?.length > 0
      ? `Shared mechanisms: ${outcome.relevance.sharedMechanismLabels.join(', ')}`
      : outcome.relevance?.relevant
        ? 'Related to this change'
        : 'Similar wording only',
    verifiedLine: outcome.verification?.at
      ? `Verified by ${outcome.verification.by?.displayName || 'a team member'} on ${new Date(outcome.verification.at).toLocaleDateString()}`
      : null,
    retainedLine: outcome.retainedAt
      ? `Retained by ${outcome.retainedBy?.displayName || 'a team member'} on ${new Date(outcome.retainedAt).toLocaleDateString()}`
      : null
  }));

  const chips = [];

  if (counts.awaitingRetention) chips.push(chip('awaiting', `${counts.awaitingRetention} awaiting sign-off`, 'warning'));

  if (counts.needsReview) chips.push(chip('review', `${counts.needsReview} need review`, 'danger'));

  if (counts.withdrawn) chips.push(chip('withdrawn', `${counts.withdrawn} withdrawn`, 'neutral'));

  if (counts.relevantSharedOutcomes) chips.push(chip('relevant', `${counts.relevantSharedOutcomes} relevant retained outcome${counts.relevantSharedOutcomes === 1 ? '' : 's'}`, 'success'));

  if (counts.sharedOutcomes && !counts.relevantSharedOutcomes) chips.push(chip('shared', `${counts.sharedOutcomes} retained from other changes`, 'neutral'));

  return {
    status: 'active',
    access,
    revision: data.revision ?? 0,
    stage: summary.stage,
    stageLabel: summary.stageLabel,
    stageTone: STAGE_TONE[summary.stage] || 'neutral',
    headline: summary.headline,
    verified: counts.verified || 0,
    retainedCount: counts.retained || 0,
    awaiting: counts.awaitingRetention || 0,
    needsReviewCount: counts.needsReview || 0,
    sharedCount: counts.sharedOutcomes || 0,
    relevantSharedCount: counts.relevantSharedOutcomes || 0,
    progressPercent: counts.verified === 0 ? 100 : Math.round(((counts.retained || 0) / counts.verified) * 100),
    chips,
    pending,
    retained,
    needsReview,
    outcomes,
    connections: data.connections || [],
    history: data.history || [],
    policy: data.policy || { requireSignOff: true },
    partial: result.status === 'partial',
    limitations: (result.limitations || []).map(item => item.message)
  };

}


export function describeKnowledge(knowledge, mitigation) {

  const model = selectKnowledge(knowledge, mitigation);

  if (model.status === 'loading') return 'Loading…';

  if (model.status === 'inactive') return 'Starts after verification';

  if (model.status === 'unavailable') return 'Unavailable';

  return `${model.stageLabel} · ${model.retainedCount} of ${model.verified} retained`;

}


export function selectKnowledgeOverlay(result) {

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


export function proofLine(proof) {

  return proofText(proof);

}


// ---------------------------------------------------------------------
// Retention form
// ---------------------------------------------------------------------

export function emptyRetentionDraft() {

  return {
    lesson: '',
    signOff: false
  };

}


export function validateRetentionDraft(draft) {

  const errors = [];

  if (!draft.signOff) {
    errors.push('Confirm that you reviewed this verified outcome and agree to share it with future changes on this site.');
  }

  if ((draft.lesson || '').length > 2000) {
    errors.push('Keep the lesson under 2000 characters.');
  }

  return errors;

}


export function retentionPayload(draft, item, revision) {

  return {
    actionId: item.actionId,
    lesson: (draft.lesson || '').trim(),
    signOff: draft.signOff === true,
    revision
  };

}


export function withdrawPayload(reason, actionId, revision) {

  return {
    operation: 'withdraw',
    actionId,
    reason: (reason || '').trim(),
    revision
  };

}


export function operationMessage(response) {

  if (response?.success) return response.message || null;

  return response?.error?.message || 'The retained knowledge could not be updated. Try again.';

}
