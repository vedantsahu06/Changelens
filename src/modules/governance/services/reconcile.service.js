/**
 * M3 re-evaluation: merges a fresh policy evaluation into the stored
 * governance state without losing user-managed data.
 *
 * Guarantees:
 *   - Obligations are matched by their stable ID; nothing is deleted.
 *   - Owners assigned by a person, evidence, acknowledgements, waivers,
 *     mitigation task references and activity history are preserved.
 *   - Statuses are not reset. VERIFIED obligations are not recreated.
 *   - Upstream fields (title, severity, explanation, sources) follow the
 *     latest evaluation, and changes are recorded in the activity log.
 *   - An obligation whose upstream trigger disappeared is kept and marked
 *     "no-longer-detected" for auditability (it is not resolved by that).
 *   - Automatic evidence is refreshed from the evaluation's observations:
 *       dependency obligations: the dependency's Jira status (as read for
 *         the requesting user) becomes system evidence; Done verifies the
 *         obligation, an open status keeps or reopens it, an unknown status
 *         leaves earlier evidence untouched;
 *       documentation obligations: a page revision newer than the
 *         obligation is attached as SUBMITTED evidence for a person to
 *         verify (a revision alone is not proof of review).
 */

import {
  STATUS,
  RULES,
  EVIDENCE_TYPES,
  EVIDENCE_STATUS,
  LIMITS,
  OPEN_STATUSES,
  severitySortKey
} from '../config/governance.config.js';

import {
  createObligation,
  upstreamFields,
  ownerFromSuggestion
} from './obligation.service.js';

import {
  recordActivity,
  settleStatus
} from './lifecycle.service.js';


export const SYSTEM_ACTOR = 'system';


function clone(value) {
  return JSON.parse(JSON.stringify(value));
}


/**
 * Updates the system evidence of a dependency obligation from the observed
 * Jira state.
 */
function refreshDependencyEvidence(obligation, observation, { now, actor }) {
  if (!observation) return;

  const key = obligation.facts?.dependencyKey;
  const id = `sys-jira-status-${String(key).toLowerCase()}`;

  const existing = obligation.evidence.find(item => item.id === id);

  // Unknown for this user: keep whatever was established before.
  if (observation.state === 'unknown') {
    if (existing) existing.lastCheckedAt = now;
    return;
  }

  const verificationStatus = observation.state === 'resolved'
    ? EVIDENCE_STATUS.VERIFIED
    : EVIDENCE_STATUS.NOT_SATISFIED;

  const record = {
    id,
    type: EVIDENCE_TYPES.JIRA_ISSUE_STATUS,
    sourceReference: key,
    description: `${key} status: ${observation.status || 'unknown'} (${observation.statusCategory || 'unknown'} category).`,
    verificationStatus,
    submittedBy: SYSTEM_ACTOR,
    submittedAt: existing?.submittedAt || now,
    verifiedBy: verificationStatus === EVIDENCE_STATUS.VERIFIED ? 'system:jira-status-check' : null,
    verifiedAt: verificationStatus === EVIDENCE_STATUS.VERIFIED
      ? (existing?.verificationStatus === EVIDENCE_STATUS.VERIFIED ? existing.verifiedAt : now)
      : null,
    checkedBy: actor,
    lastCheckedAt: now,
    accessCheck: 'accessible',
    note: 'Checked automatically from Jira as the user who refreshed governance.'
  };

  if (!existing) {
    obligation.evidence.push(record);
  } else {
    if (existing.verificationStatus !== verificationStatus) {
      recordActivity(obligation, {
        at: now,
        actor,
        action: 'evidence-rechecked',
        detail: `${key} is now ${observation.state} (${observation.status || 'unknown'}).`
      });
    }

    Object.assign(existing, record);
  }
}


/**
 * Attaches a newer page revision as evidence awaiting verification.
 */
function refreshDocumentEvidence(obligation, revisedAt, { now, actor }) {
  if (!revisedAt) return;

  const raisedAt = Date.parse(obligation.createdAt);
  const revised = Date.parse(revisedAt);

  if (!Number.isFinite(raisedAt) || !Number.isFinite(revised) || revised <= raisedAt) return;

  const pageId = obligation.facts?.documentId;
  const id = `sys-page-revision-${pageId}-${revised}`;

  if (obligation.evidence.some(item => item.id === id)) return;
  if (obligation.evidence.length >= LIMITS.MAX_EVIDENCE_PER_OBLIGATION) return;

  obligation.evidence.push({
    id,
    type: EVIDENCE_TYPES.CONFLUENCE_PAGE,
    sourceReference: String(pageId),
    description: `The page was revised on ${new Date(revised).toISOString().slice(0, 10)}, after this obligation was raised. A person must verify the revision covers this change.`,
    verificationStatus: EVIDENCE_STATUS.SUBMITTED,
    submittedBy: SYSTEM_ACTOR,
    submittedAt: now,
    verifiedBy: null,
    verifiedAt: null,
    checkedBy: actor,
    lastCheckedAt: now,
    accessCheck: 'accessible',
    note: 'Detected automatically; requires verification.'
  });

  recordActivity(obligation, {
    at: now,
    actor,
    action: 'evidence-detected',
    detail: 'A newer revision of the page was detected and attached for verification.'
  });
}


/**
 * Updates an existing obligation from a fresh requirement.
 */
function updateFromRequirement(obligation, requirement, { now, actor }) {
  const previousSeverity = obligation.severity;
  const wasDetected = obligation.detection?.state === 'active';

  Object.assign(obligation, upstreamFields(requirement));

  // Derived or missing owners follow Jira; owners assigned by a person stay.
  if (obligation.owner?.assignmentStatus !== 'assigned') {
    const derived = ownerFromSuggestion(requirement.suggestedOwner, requirement.team, now);

    if (derived.accountId !== obligation.owner?.accountId || derived.team !== obligation.owner?.team) {
      obligation.owner = derived;
    }
  }

  obligation.detection = {
    ...obligation.detection,
    state: 'active',
    lastDetectedAt: now
  };

  if (!wasDetected) {
    recordActivity(obligation, {
      at: now,
      actor,
      action: 'detected-again',
      detail: 'The upstream trigger was detected again.'
    });
  }

  if (previousSeverity !== obligation.severity) {
    recordActivity(obligation, {
      at: now,
      actor,
      action: 'severity-changed',
      detail: `Severity changed from ${previousSeverity} to ${obligation.severity}.`
    });
  }

  obligation.updatedAt = now;
}


/**
 * Merges an evaluation into the stored obligations.
 *
 * @param {object[]} existing    Stored obligations (not modified).
 * @param {object}   evaluation  Output of evaluatePolicies.
 * @param {object}   options     { now, actor }
 *
 * @returns {{ obligations: object[], changes: object, limitations: object[] }}
 */
export function reconcileObligations(existing, evaluation, { now, actor }) {
  const obligations = (existing || []).map(clone);
  const byId = new Map(obligations.map(obligation => [obligation.id, obligation]));

  const changes = { created: [], updated: [], noLongerDetected: [], verified: [], reopened: [] };
  const limitations = [];

  const generatedIds = new Set();
  const fresh = [];

  for (const requirement of evaluation.requirements) {
    const candidate = createObligation(requirement, { now });

    generatedIds.add(candidate.id);

    const current = byId.get(candidate.id);

    if (current) {
      updateFromRequirement(current, requirement, { now, actor });
      changes.updated.push(current.id);
    } else {
      fresh.push(candidate);
    }
  }

  // Bound the stored record: keep existing obligations, add new ones by
  // severity until the limit.
  const room = Math.max(0, LIMITS.MAX_OBLIGATIONS - obligations.length);

  const accepted = fresh
    .sort((a, b) => severitySortKey(b.severity) - severitySortKey(a.severity) || a.id.localeCompare(b.id))
    .slice(0, room);

  if (accepted.length < fresh.length) {
    limitations.push({
      id: 'm3:limitation:obligation-limit-reached',
      source: 'M3',
      code: 'OBLIGATION_LIMIT_REACHED',
      message: `${fresh.length - accepted.length} lower-severity obligations were not recorded because the limit of ${LIMITS.MAX_OBLIGATIONS} obligations was reached.`,
      affects: ['all']
    });
  }

  for (const obligation of accepted) {
    obligations.push(obligation);
    byId.set(obligation.id, obligation);
    changes.created.push(obligation.id);
  }

  // Obligations whose trigger is gone are kept for audit.
  for (const obligation of obligations) {
    if (generatedIds.has(obligation.id)) continue;
    if (obligation.detection?.state !== 'active') continue;

    // Dependencies that were resolved are handled by their evidence below.
    const dependencyKey = obligation.facts?.dependencyKey;
    const resolved = obligation.ruleKey === RULES.UNRESOLVED_DEPENDENCY &&
      evaluation.observations?.dependencyStates?.[dependencyKey]?.state === 'resolved';

    if (resolved) continue;

    obligation.detection = { ...obligation.detection, state: 'no-longer-detected' };

    recordActivity(obligation, {
      at: now,
      actor,
      action: 'no-longer-detected',
      detail: OPEN_STATUSES.has(obligation.status)
        ? 'The upstream trigger is no longer detected. The obligation is kept for review; it is not resolved by this.'
        : 'The upstream trigger is no longer detected.'
    });

    changes.noLongerDetected.push(obligation.id);
  }

  // Automatic evidence, then status settlement.
  for (const obligation of obligations) {
    const before = obligation.status;

    if (obligation.ruleKey === RULES.UNRESOLVED_DEPENDENCY) {
      refreshDependencyEvidence(
        obligation,
        evaluation.observations?.dependencyStates?.[obligation.facts?.dependencyKey],
        { now, actor }
      );
    }

    if (obligation.ruleKey === RULES.STALE_DOCUMENTATION && obligation.status !== STATUS.WAIVED) {
      refreshDocumentEvidence(
        obligation,
        evaluation.observations?.documentRevisions?.[obligation.facts?.documentId],
        { now, actor }
      );
    }

    settleStatus(obligation, { actor, now });

    if (before !== STATUS.VERIFIED && obligation.status === STATUS.VERIFIED) {
      changes.verified.push(obligation.id);
    }

    if (before === STATUS.VERIFIED && obligation.status !== STATUS.VERIFIED) {
      changes.reopened.push(obligation.id);
    }
  }

  return { obligations, changes, limitations };
}
