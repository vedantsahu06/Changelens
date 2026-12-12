/**
 * Verification rules for S2 — Verification Engine (pure functions).
 *
 * For every planned action of the approved mitigation plan S2 derives a
 * verification state from three things:
 *
 *   1. the plan item S1 keeps (its definition of done and Jira work),
 *   2. the live Jira work, as the current user can see it (status,
 *      resolution, when it was resolved, its attachments),
 *   3. the verifications people recorded (outcome, proof, note).
 *
 * The rules are deterministic and explainable: every state carries the
 * reasons and the automatic checks behind it, so the panel and Rovo can
 * say exactly why an action is (not) verified.
 */

import { createHash, randomUUID } from 'node:crypto';

import {
  LIMITS,
  NON_FIX_RESOLUTIONS,
  POLICY,
  VERIFICATION_SCHEMA_VERSION,
  VERIFICATION_STATES,
  VERIFICATION_STATE_LABELS
} from '../config/verification.config.js';


const NON_FIX = new Set(NON_FIX_RESOLUTIONS);


export class VerificationError extends Error {

  constructor(code, message) {

    super(message);

    this.name = 'VerificationError';

    this.code = code;

  }

}


function normalizeText(value) {

  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

}


/**
 * Fingerprint of what "done" means for an action. A verification is bound
 * to it: when someone edits the definition of done afterwards, the old
 * verification no longer proves the new criteria.
 */
export function criteriaFingerprint(item) {

  return createHash('sha256')
    .update(`${normalizeText(item?.completionCriteria)}|${normalizeText(item?.expectedEvidence)}`)
    .digest('hex')
    .slice(0, 16);

}


export function isNonFixResolution(name) {

  return Boolean(name) && NON_FIX.has(normalizeText(name).replace(/[’`]/g, "'"));

}


function time(value) {

  const parsed = Date.parse(value || '');

  return Number.isFinite(parsed) ? parsed : null;

}


/**
 * The verification that currently counts for an action: the latest one
 * recorded against its current Jira work that nobody revoked.
 */
export function currentAttempt(entry, workKey) {

  const attempts = entry?.attempts || [];

  for (let index = attempts.length - 1; index >= 0; index -= 1) {

    const attempt = attempts[index];

    if (attempt.revokedAt) continue;

    if (workKey && attempt.workKey !== workKey) continue;

    return attempt;

  }

  return null;

}


// "reason." + ". " must not read "reason..".
function sentence(text) {

  return String(text || '').trim().replace(/[.!?]+$/, '');

}


function check(id, label, passed, detail = null) {

  return { id, label, passed, detail };

}


/**
 * Verification state of one plan item.
 *
 * @param {object} params
 * @param {object} params.item         S1 plan item (record.items[])
 * @param {object} [params.live]       live Jira work: { visible, key,
 *                                     workStatus, status, resolution,
 *                                     resolvedAt, assignee, attachments }
 * @param {object} [params.entry]      S2 entry for the action ({ attempts })
 * @param {Map}    [params.proofStatus] proof key -> { accessible }
 * @param {object} [params.policy]
 * @returns {object|null} null for dropped actions (an accepted risk is
 *                        never "verified").
 */
export function deriveVerification({ item, live = null, entry = null, proofStatus = new Map(), policy = POLICY }) {

  if (!item || item.decision === 'dropped') return null;

  const reasons = [];

  const checks = [];

  const workKey = item.work?.issueKey || null;

  const attempt = workKey ? currentAttempt(entry, workKey) : null;

  const previous = currentAttempt(entry, null);

  const result = (state, extra = {}) => ({
    state,
    label: VERIFICATION_STATE_LABELS[state],
    reasons,
    checks,
    attempt,
    selfVerified: Boolean(attempt?.selfVerified),
    ...extra
  });


  if (!workKey) {
    reasons.push('No Jira work tracks this action yet.');
    if (previous) reasons.push(`An earlier verification was recorded against ${previous.workKey}, which is no longer tracked.`);
    return result(VERIFICATION_STATES.NOT_READY);
  }

  if (!live || live.visible === false) {
    reasons.push(`${workKey} cannot be read: it was deleted or you do not have access to it. It is not counted as verified.`);
    checks.push(check('work-visible', 'Jira work can be read', false, workKey));
    return result(VERIFICATION_STATES.UNAVAILABLE);
  }

  const done = live.workStatus === 'done';

  checks.push(check('work-done', 'Jira work is done', done, live.status || null));


  if (!done) {
    if (attempt?.outcome === 'verified') {
      reasons.push(`${workKey} was reopened after it was verified. Verify it again when it is done.`);
    } else if (attempt?.outcome === 'failed') {
      reasons.push(`The last verification failed${attempt.failureReason ? `: ${sentence(attempt.failureReason)}` : ''}. ${workKey} is being reworked.`);
    } else {
      reasons.push(`${workKey} is ${live.status ? `in "${live.status}"` : 'not done'}. Verify the outcome once it is done.`);
    }
    return result(VERIFICATION_STATES.NOT_READY);
  }


  const nonFix = isNonFixResolution(live.resolution);

  checks.push(check(
    'resolution',
    'Closed as completed work',
    !nonFix,
    live.resolution ? `Resolution: ${live.resolution}` : 'No resolution set'
  ));

  if (nonFix) {
    reasons.push(`${workKey} was closed as "${live.resolution}", so the action was not carried out. Reassess the plan: track follow-up work, or drop the action and accept the risk.`);
    return result(VERIFICATION_STATES.CLOSED_WITHOUT_FIX);
  }


  if (!attempt) {
    reasons.push(`${workKey} is done. Check the outcome against the definition of done and record the result with proof.`);
    if (previous && previous.workKey !== workKey) {
      reasons.push(`An earlier verification was recorded against ${previous.workKey}.`);
    }
    return result(VERIFICATION_STATES.READY);
  }


  const resolvedAt = time(live.resolvedAt);

  const attemptAt = time(attempt.at);

  const redoneAfter = resolvedAt !== null && attemptAt !== null && resolvedAt > attemptAt + policy.reopenGraceMs;


  if (attempt.outcome === 'failed') {
    if (redoneAfter) {
      reasons.push(`The last verification failed, and ${workKey} was finished again afterwards. Verify the new outcome.`);
      return result(VERIFICATION_STATES.READY, { previousOutcome: 'failed' });
    }
    reasons.push(`Verification failed${attempt.failureReason ? `: ${sentence(attempt.failureReason)}` : ''}. Reassess the plan: create follow-up work for the action, or stop tracking it and drop it to accept the risk.`);
    return result(VERIFICATION_STATES.FAILED);
  }


  // Verified: still valid only if nothing it relied on changed.

  const unchanged = attempt.criteriaFingerprint === criteriaFingerprint(item);

  checks.push(check('criteria-unchanged', 'Definition of done unchanged since verification', unchanged));

  const deletedAttachments = (attempt.proofs || []).filter(
    proof => proof.kind === 'attachment' && proofStatus.get(proofKey(proof))?.deleted
  );

  const proofsAccessible = (attempt.proofs || []).filter(proof => proofStatus.get(proofKey(proof))?.accessible !== false);

  checks.push(check(
    'proof',
    'Proof recorded',
    deletedAttachments.length === 0 && (attempt.proofs || []).length >= policy.minProofs,
    `${(attempt.proofs || []).length} proof${(attempt.proofs || []).length === 1 ? '' : 's'}${proofsAccessible.length < (attempt.proofs || []).length ? `, ${(attempt.proofs || []).length - proofsAccessible.length} you cannot open` : ''}`
  ));

  checks.push(check(
    'independent',
    'Verified by someone other than the assignee',
    attempt.selfVerified ? false : true,
    attempt.selfVerified ? 'The assignee verified their own work.' : null
  ));


  if (redoneAfter) {
    reasons.push(`${workKey} was reopened and finished again after it was verified. Verify the new outcome.`);
    return result(VERIFICATION_STATES.STALE);
  }

  if (!unchanged) {
    reasons.push('The definition of done was changed after this action was verified. Verify it against the new criteria.');
    return result(VERIFICATION_STATES.STALE);
  }

  if (deletedAttachments.length > 0) {
    reasons.push(`Proof was removed from ${workKey} after verification (${deletedAttachments.map(proof => proof.title || proof.ref).join(', ')}). Verify it again with current proof.`);
    return result(VERIFICATION_STATES.STALE);
  }

  reasons.push(`Verified${attempt.by?.displayName ? ` by ${attempt.by.displayName}` : ''} with ${(attempt.proofs || []).length} proof${(attempt.proofs || []).length === 1 ? '' : 's'}.`);

  if (attempt.selfVerified) reasons.push('The assignee verified their own work; a second reviewer is recommended.');

  return result(VERIFICATION_STATES.VERIFIED);

}


export function proofKey(proof) {

  return `${proof.kind}:${proof.ref}`;

}


// ---------------------------------------------------------------------
// Record changes
// ---------------------------------------------------------------------

export function emptyRecord(issueKey, nowIso) {

  return {
    schemaVersion: VERIFICATION_SCHEMA_VERSION,
    issueKey,
    entries: {},
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso
  };

}


function appendHistory(history, event) {

  return [...(history || []), event].slice(-LIMITS.maxHistory);

}


function actorRef(actor) {

  return {
    accountId: actor?.accountId || null,
    displayName: actor?.displayName || null
  };

}


/**
 * Adds a verification attempt. Inputs are validated by the request
 * handler (state, permissions, proof); this only builds the record.
 */
export function recordAttempt(record, {
  item,
  live,
  outcome,
  proofs,
  note,
  failureReason,
  actor,
  planId,
  nowIso
}) {

  const workKey = item.work.issueKey;

  const attempt = {
    id: randomUUID(),
    outcome,
    workKey,
    planId: planId || null,
    workResolvedAt: live?.resolvedAt || null,
    workResolution: live?.resolution || null,
    criteriaFingerprint: criteriaFingerprint(item),
    criteria: item.completionCriteria || null,
    proofs,
    note: note || null,
    failureReason: outcome === 'failed' ? failureReason : null,
    by: actorRef(actor),
    selfVerified: Boolean(actor?.accountId && live?.assignee?.accountId === actor.accountId),
    at: nowIso
  };

  const entry = record.entries?.[item.actionId] || { attempts: [] };

  const attempts = [...entry.attempts, attempt].slice(-LIMITS.maxAttempts);

  return {
    record: {
      ...record,
      entries: { ...record.entries, [item.actionId]: { attempts } },
      history: appendHistory(record.history, {
        at: nowIso,
        event: outcome,
        actionId: item.actionId,
        title: item.title,
        workKey,
        proofCount: proofs.length,
        by: attempt.by,
        selfVerified: attempt.selfVerified,
        ...(outcome === 'failed' ? { reason: failureReason } : {})
      }),
      updatedAt: nowIso
    },
    attempt
  };

}


/**
 * Revokes the verification that currently counts for an action. The
 * attempt stays in the record (audit trail) with who revoked it and why.
 */
export function revokeAttempt(record, { item, reason, actor, nowIso }) {

  const entry = record?.entries?.[item.actionId];

  const attempt = currentAttempt(entry, item.work?.issueKey || null);

  if (!attempt) {
    throw new VerificationError('NOTHING_TO_REVOKE', 'There is no verification to withdraw for this action.');
  }

  const attempts = entry.attempts.map(value => value.id === attempt.id
    ? { ...value, revokedAt: nowIso, revokedBy: actorRef(actor), revokeReason: reason }
    : value);

  return {
    ...record,
    entries: { ...record.entries, [item.actionId]: { attempts } },
    history: appendHistory(record.history, {
      at: nowIso,
      event: 'revoked',
      actionId: item.actionId,
      title: item.title,
      workKey: attempt.workKey,
      outcome: attempt.outcome,
      reason,
      by: actorRef(actor)
    }),
    updatedAt: nowIso
  };

}
