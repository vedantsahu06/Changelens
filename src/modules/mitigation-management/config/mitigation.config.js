/**
 * Configuration for S1 — Mitigation Management.
 *
 * S1 is a workflow module: it keeps the mitigation plan an engineer
 * approved, turns approved actions into tracked Jira work, and tracks that
 * work until it is done and ready for verification (S2). All limits and
 * labels it uses are kept here so the behaviour is visible in one place.
 */

export const MITIGATION_VERSION = '1.0.0';

export const MITIGATION_RULE_SET = 's1-workflow-v1';

export const PLAN_SCHEMA_VERSION = 1;


/**
 * Lifecycle of an approved plan.
 *
 *   approved               approved, no Jira work created yet
 *   in-progress            some approved actions are tracked in Jira
 *   awaiting-verification  every planned action is done; S2 verifies
 *                          the outcome (a created or finished task alone
 *                          does not prove that the risk is resolved)
 *   verified               every planned action is done and S2 verified
 *                          each outcome with proof
 */
export const PLAN_STAGES = Object.freeze({
  APPROVED: 'approved',
  IN_PROGRESS: 'in-progress',
  AWAITING_VERIFICATION: 'awaiting-verification',
  VERIFIED: 'verified'
});

export const PLAN_STAGE_LABELS = Object.freeze({
  approved: 'Approved, not yet tracked',
  'in-progress': 'In progress',
  'awaiting-verification': 'Done, awaiting verification',
  verified: 'Done and verified'
});


/**
 * Decision an engineer recorded for one action of the plan.
 *   planned  the action will be done
 *   dropped  the action will not be done; a reason is required. Dropping
 *            an action records an acknowledgement, it never resolves the
 *            risk the action was meant to mitigate.
 */
export const DECISIONS = Object.freeze({
  PLANNED: 'planned',
  DROPPED: 'dropped'
});


/**
 * Status of one plan item, derived from its decision and its Jira work:
 *   not-tracked   planned, no Jira work yet
 *   todo          Jira work exists and has not started
 *   in-progress   Jira work is in progress
 *   done          Jira work is done (awaiting verification)
 *   unavailable   the Jira work cannot be read (deleted or no access)
 *   dropped       the engineer decided not to do it
 */
export const ITEM_STATUS = Object.freeze({
  NOT_TRACKED: 'not-tracked',
  TODO: 'todo',
  IN_PROGRESS: 'in-progress',
  DONE: 'done',
  UNAVAILABLE: 'unavailable',
  DROPPED: 'dropped'
});

export const ITEM_STATUS_LABELS = Object.freeze({
  'not-tracked': 'Not tracked in Jira',
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done, awaiting verification',
  unavailable: 'Jira work not visible',
  dropped: 'Dropped'
});


/**
 * How S1 creates Jira work.
 *
 * Subtasks of the change are preferred: they stay attached to the change,
 * and the blast radius never treats a subtask as a dependency. When the
 * change is itself a subtask (or the project has no subtask type), a task
 * is created and linked to the change with a non-blocking link type, so
 * the new work is never mistaken for a blocker of the change.
 */
export const JIRA_WORK = Object.freeze({
  // Label on every created issue, for discovery in Jira.
  label: 'changelens-mitigation',
  // Issue property on every created issue (for idempotency recovery).
  propertyKey: 'changelens-mitigation',
  summaryPrefix: 'Mitigation: ',
  // Link types tried, in order, when a linked task is created.
  linkTypes: ['Relates', 'Relates to', 'Cloners'],
  // Jira priority names tried, in order, for each plan priority.
  priorityNames: {
    P1: ['High', 'Highest', 'Critical', 'Major'],
    P2: ['Medium', 'Normal', 'Major'],
    P3: ['Low', 'Minor', 'Lowest']
  }
});


export const LIMITS = Object.freeze({
  maxItems: 40,
  // Jira issues created in one request (each is one REST call; this keeps
  // a request comfortably inside the Forge resolver time limit).
  maxCreatePerRequest: 12,
  createConcurrency: 3,
  maxHistory: 60,
  maxTitle: 200,
  maxCriteria: 1000,
  maxReason: 500,
  maxFindings: 25,
  // A plan lock older than this is considered abandoned.
  lockTtlMs: 90 * 1000,
  maxOwnerResults: 10
});
