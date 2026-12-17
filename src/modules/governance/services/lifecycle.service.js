/**
 * M3 obligation lifecycle — pure rules.
 *
 * Semantics enforced here:
 *   - VERIFIED is reached only when every required piece of evidence has a
 *     VERIFIED evidence record of an accepted type. Marking work complete,
 *     creating a Jira task or acknowledging a risk never verifies anything.
 *   - Evidence that could not be checked (UNKNOWN, INACCESSIBLE) or system
 *     evidence that is not satisfied never counts.
 *   - WAIVED is a separate terminal state with its own record; it is never
 *     reported as VERIFIED.
 *   - A system-verified obligation (for example a dependency whose Jira
 *     status was Done) is reopened when that evidence stops holding.
 */

import {
  STATUS,
  OPEN_STATUSES,
  USER_TRANSITIONS,
  EVIDENCE_STATUS,
  LIMITS
} from '../config/governance.config.js';


/**
 * Whether a user may move an obligation from `from` to `to`.
 */
export function canTransition(from, to) {
  return (USER_TRANSITIONS[from] || []).includes(to);
}


/**
 * Required evidence that is satisfied / still missing.
 */
export function evidenceCoverage(obligation) {
  const verified = (obligation.evidence || []).filter(item =>
    item.verificationStatus === EVIDENCE_STATUS.VERIFIED
  );

  const satisfied = [];
  const missing = [];

  for (const requirement of obligation.requiredEvidence || []) {
    const match = verified.find(item => requirement.acceptedTypes.includes(item.type));

    if (match) {
      satisfied.push({ requirementId: requirement.id, evidenceId: match.id });
    } else {
      missing.push(requirement.id);
    }
  }

  return {
    satisfied,
    missing,
    complete: (obligation.requiredEvidence || []).length > 0 && missing.length === 0
  };
}


/** Evidence submitted by a person and waiting for verification. */
export function pendingEvidence(obligation) {
  return (obligation.evidence || []).filter(item =>
    item.verificationStatus === EVIDENCE_STATUS.SUBMITTED
  );
}


/**
 * Appends an activity entry, keeping the most recent entries only.
 */
export function recordActivity(obligation, entry) {
  const activity = [...(obligation.activity || []), entry];

  obligation.activity = activity.slice(-LIMITS.MAX_ACTIVITY_PER_OBLIGATION);
  obligation.updatedAt = entry.at;
}


/**
 * Brings an obligation's status in line with its evidence:
 *
 *   open + all required evidence verified      -> VERIFIED
 *   VERIFIED + evidence no longer satisfied     -> REQUIRED (reopened)
 *   PENDING_VERIFICATION + nothing left to check -> IN_PROGRESS
 *
 * WAIVED obligations are left alone. Mutates and returns the obligation.
 */
export function settleStatus(obligation, { actor, now }) {
  if (obligation.status === STATUS.WAIVED) return obligation;

  const coverage = evidenceCoverage(obligation);

  if (OPEN_STATUSES.has(obligation.status) && coverage.complete) {
    const verifier = coverage.satisfied
      .map(item => obligation.evidence.find(evidence => evidence.id === item.evidenceId)?.verifiedBy)
      .find(Boolean) || actor;

    obligation.status = STATUS.VERIFIED;
    obligation.statusReason = null;
    obligation.verifiedAt = now;
    obligation.verifiedBy = verifier;
    obligation.resolvedAt = now;

    recordActivity(obligation, {
      at: now,
      actor,
      action: 'verified',
      detail: 'All required evidence is verified.'
    });

    return obligation;
  }

  if (obligation.status === STATUS.VERIFIED && !coverage.complete) {
    obligation.status = STATUS.REQUIRED;
    obligation.statusReason = 'Previously verified evidence no longer holds.';
    obligation.verifiedAt = null;
    obligation.verifiedBy = null;
    obligation.resolvedAt = null;

    recordActivity(obligation, {
      at: now,
      actor,
      action: 'reopened',
      detail: 'Previously verified evidence no longer holds.'
    });

    return obligation;
  }

  if (
    obligation.status === STATUS.PENDING_VERIFICATION &&
    pendingEvidence(obligation).length === 0
  ) {
    obligation.status = STATUS.IN_PROGRESS;
    obligation.statusReason = 'No evidence is waiting for verification.';

    recordActivity(obligation, {
      at: now,
      actor,
      action: 'status-changed',
      detail: 'Returned to In progress: no evidence is waiting for verification.'
    });
  }

  return obligation;
}


/**
 * Whether `actorAccountId` is independent of the evidence/obligation, as
 * required for verification and reviews when the policy demands it.
 *
 * Independent means: not the submitter of the evidence being verified, not
 * the obligation owner and not the assignee of the change itself.
 */
export function isIndependent(actorAccountId, { submittedBy = null, obligation = null, changeAssigneeId = null }) {
  if (!actorAccountId) return false;
  if (submittedBy && submittedBy === actorAccountId) return false;
  if (obligation?.owner?.accountId && obligation.owner.accountId === actorAccountId) return false;
  if (changeAssigneeId && changeAssigneeId === actorAccountId) return false;

  return true;
}


/**
 * Actions available to a user on an obligation, given their permissions.
 * The backend enforces the same rules; this lets the UI enable controls
 * accordingly.
 */
export function availableActions(obligation, permissions, { requireIndependentVerification = true, actorAccountId = null, changeAssigneeId = null, waivableSeverities = [] } = {}) {
  const open = OPEN_STATUSES.has(obligation.status);
  const canEdit = permissions?.canEdit === true;

  const verifiable = pendingEvidence(obligation).some(item =>
    !requireIndependentVerification ||
    isIndependent(actorAccountId, { submittedBy: item.submittedBy, obligation, changeAssigneeId })
  );

  return {
    assignOwner: open && canEdit,
    start: open && canEdit && canTransition(obligation.status, STATUS.IN_PROGRESS),
    block: open && canEdit && canTransition(obligation.status, STATUS.BLOCKED),
    reset: open && canEdit && canTransition(obligation.status, STATUS.REQUIRED),
    submitEvidence: open && canEdit,
    requestVerification:
      open && canEdit &&
      canTransition(obligation.status, STATUS.PENDING_VERIFICATION) &&
      pendingEvidence(obligation).length > 0,
    verifyEvidence: open && canEdit && verifiable,
    acknowledgeRisk: canEdit,
    recordReview:
      open &&
      permissions?.canBrowse === true &&
      (obligation.requiredEvidence || []).some(item => item.acceptedTypes.includes('review-acknowledgement')) &&
      (!requireIndependentVerification ||
        isIndependent(actorAccountId, { obligation, changeAssigneeId })),
    createMitigationTask:
      open && permissions?.canCreateTasks === true && !obligation.mitigationTask?.issueKey,
    retryTaskLink:
      permissions?.canCreateTasks === true &&
      Boolean(obligation.mitigationTask?.issueKey) &&
      obligation.mitigationTask?.linkStatus !== 'linked',
    waive:
      open && permissions?.canAdminister === true &&
      waivableSeverities.includes(obligation.severity)
  };
}
