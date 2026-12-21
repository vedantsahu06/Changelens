/**
 * Plan model for S1 — Mitigation Management.
 *
 * Pure functions that create and change the approved plan record. They
 * perform no I/O, so every rule (what can be approved, what an edit may
 * contain, what a drop needs) is unit-testable and the request handler
 * only loads, calls these and saves.
 *
 * The record (see repositories/plan.repository.js):
 *
 *   {
 *     schemaVersion, issueKey, planId, revision,
 *     approvedBy { accountId }, approvedAt,
 *     source { m4PlanId, snapshotId, analysisVersion, strategyId },
 *     items: [ PlanItem ], history: [ HistoryEntry ]
 *   }
 *
 *   PlanItem {
 *     actionId, title, description, type, phase, priority,
 *     releaseBlocking, riskIds, riskTitles, riskSeverity,
 *     completionCriteria, expectedEvidence, steps,
 *     owner { accountId, displayName } | null, dueDate 'YYYY-MM-DD' | null,
 *     decision 'planned' | 'dropped', dropReason,
 *     work { issueKey, issueId, mode 'created' | 'linked', kind, at, by } | null,
 *     addedAt, addedBy, origin 'approval' | 'amendment'
 *   }
 *
 * M4 stays the source of what to do; S1 records what the engineer decided
 * and tracks it. Content comes from the M4 result computed on the server,
 * never from the client, so the approved plan is exactly what M4 proposed
 * plus the engineer's explicit edits.
 */

import { createHash } from 'node:crypto';

import {
  PLAN_SCHEMA_VERSION,
  DECISIONS,
  LIMITS
} from '../config/mitigation.config.js';


export class PlanError extends Error {

  constructor(code, message, details = {}) {

    super(message);

    this.name = 'PlanError';

    this.code = code;

    this.details = details;

  }

}


const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;


// ---------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------

function cleanText(value, max) {

  if (value === undefined || value === null) return null;

  if (typeof value !== 'string') {
    throw new PlanError('INVALID_INPUT', 'Text fields must be strings.');
  }

  // Collapse control characters (except newlines) and trim.
  const text = value.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').trim();

  if (text.length > max) {
    throw new PlanError('INVALID_INPUT', `Text is longer than ${max} characters.`);
  }

  return text || null;

}


export function validateDueDate(value) {

  if (value === undefined || value === null || value === '') return null;

  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new PlanError('INVALID_DUE_DATE', 'Due dates must be dates in the form YYYY-MM-DD.');
  }

  const date = new Date(`${value}T00:00:00Z`);

  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new PlanError('INVALID_DUE_DATE', `${value} is not a valid date.`);
  }

  return value;

}


export function validateOwner(value) {

  if (value === undefined || value === null) return null;

  if (typeof value !== 'object' || !ACCOUNT_ID_PATTERN.test(value.accountId || '')) {
    throw new PlanError('INVALID_OWNER', 'The owner must be a Jira user.');
  }

  return {
    accountId: value.accountId,
    displayName: cleanText(value.displayName, 120) || null
  };

}


function historyEntry(event, actor, now, extra = {}) {

  return {
    at: new Date(now).toISOString(),
    accountId: actor,
    event,
    ...extra
  };

}


export function appendHistory(record, entries) {

  const history = [...(record.history || []), ...entries];

  // Keep the approval entry and the latest events.
  if (history.length <= LIMITS.maxHistory) return history;

  const approval = history.find(entry => entry.event === 'approved');

  const tail = history.slice(-(LIMITS.maxHistory - 1));

  return approval && !tail.includes(approval) ? [approval, ...tail] : history.slice(-LIMITS.maxHistory);

}


// ---------------------------------------------------------------------
// Items from M4 actions
// ---------------------------------------------------------------------

function isOpenAction(action) {

  return action && action.status !== 'done';

}


function isMustDo(item) {

  return item.priority === 'P1' && item.phase === 'before-release';

}


function itemFromAction(action, risksById, { now, actor, origin }) {

  const risks = (action.mitigates || [])
    .map(id => risksById.get(id))
    .filter(Boolean);

  return {
    actionId: action.id,
    title: (action.title || action.id).slice(0, LIMITS.maxTitle),
    description: action.description ? String(action.description).slice(0, 600) : null,
    type: action.type || null,
    phase: action.phase || 'before-release',
    priority: action.priority?.level || 'P3',
    releaseBlocking: Boolean(action.priority?.releaseBlocking),
    riskIds: risks.map(risk => risk.id),
    riskTitles: risks.map(risk => risk.title).slice(0, 5),
    riskSeverity: action.riskSeverity || null,
    // Preserve upstream evidence/entity references (for example M0 code
    // files/symbols) so S2 and S3 can carry the same traceability.
    evidenceRefs: (action.evidenceRefs || []).slice(0, 20),
    entityIds: (action.entityIds || []).slice(0, 20),
    completionCriteria: action.completionCriteria
      ? String(action.completionCriteria).slice(0, LIMITS.maxCriteria)
      : null,
    expectedEvidence: action.expectedEvidence ? String(action.expectedEvidence).slice(0, 300) : null,
    steps: (action.steps || []).slice(0, 6).map(step => String(step).slice(0, 300)),
    owner: action.owner?.accountId && ACCOUNT_ID_PATTERN.test(action.owner.accountId)
      ? { accountId: action.owner.accountId, displayName: action.owner.displayName || null }
      : null,
    dueDate: null,
    decision: DECISIONS.PLANNED,
    dropReason: null,
    work: null,
    addedAt: new Date(now).toISOString(),
    addedBy: actor,
    origin
  };

}


function applyEdit(item, edit = {}) {

  const next = { ...item };

  if (Object.hasOwn(edit, 'owner')) next.owner = validateOwner(edit.owner);

  if (Object.hasOwn(edit, 'dueDate')) next.dueDate = validateDueDate(edit.dueDate);

  if (Object.hasOwn(edit, 'completionCriteria')) {
    const criteria = cleanText(edit.completionCriteria, LIMITS.maxCriteria);
    if (!criteria) {
      throw new PlanError('INVALID_INPUT', `"${item.title}" needs a definition of done.`);
    }
    next.completionCriteria = criteria;
  }

  if (Object.hasOwn(edit, 'include') || Object.hasOwn(edit, 'decision')) {

    const dropped = edit.include === false || edit.decision === DECISIONS.DROPPED;

    if (dropped) {

      const reason = cleanText(edit.dropReason, LIMITS.maxReason);

      if (!reason) {
        throw new PlanError(
          'DROP_REASON_REQUIRED',
          `Say why "${item.title}" will not be done. Dropping an action records the decision; it does not resolve the risk.`,
          { actionId: item.actionId }
        );
      }

      if (item.work) {
        throw new PlanError(
          'ACTION_TRACKED',
          `"${item.title}" is already tracked in Jira as ${item.work.issueKey}. Unlink it before dropping the action.`,
          { actionId: item.actionId }
        );
      }

      next.decision = DECISIONS.DROPPED;
      next.dropReason = reason;

    } else {

      next.decision = DECISIONS.PLANNED;
      next.dropReason = null;

    }

  }

  return next;

}


function planIdFor(issueKey, m4PlanId, now) {

  return `S1:plan:${createHash('sha256')
    .update(JSON.stringify([issueKey, m4PlanId, now]))
    .digest('hex')
    .slice(0, 16)}`;

}


/**
 * Creates the approved plan from the M4 result the engineer reviewed.
 *
 * @param {object} params
 * @param {object} params.m4        M4 result computed on the server.
 * @param {string} params.issueKey  The change.
 * @param {object} [params.edits]   { [actionId]: { include, dropReason,
 *                                   owner, dueDate, completionCriteria } }
 * @param {string} params.actor     Account ID of the approver.
 * @param {number} params.now       Time of approval (ms).
 */
export function buildApprovedPlan({ m4, issueKey, edits = {}, actor, now }) {

  const actions = (m4?.data?.actions || []).filter(isOpenAction);

  if (actions.length === 0) {
    throw new PlanError('NOTHING_TO_APPROVE', 'The plan has no open actions to approve.');
  }

  if (edits && typeof edits !== 'object') {
    throw new PlanError('INVALID_INPUT', 'Plan edits must be an object.');
  }

  const known = new Set(actions.map(action => action.id));

  const unknown = Object.keys(edits || {}).filter(id => !known.has(id));

  if (unknown.length > 0) {
    throw new PlanError(
      'PLAN_CHANGED',
      'The plan changed since it was loaded. Review the current plan and approve again.',
      { unknownActionIds: unknown.slice(0, 5) }
    );
  }

  const risksById = new Map((m4.data.risks || []).map(risk => [risk.id, risk]));

  const items = actions
    .slice(0, LIMITS.maxItems)
    .map(action => applyEdit(
      itemFromAction(action, risksById, { now, actor, origin: 'approval' }),
      edits?.[action.id]
    ));

  if (!items.some(item => item.decision === DECISIONS.PLANNED)) {
    throw new PlanError(
      'NOTHING_PLANNED',
      'Keep at least one action in the plan. To accept every risk without mitigation, do not approve a plan.'
    );
  }

  const m4PlanId = m4.data.mitigationPlan?.id || null;

  const dropped = items.filter(item => item.decision === DECISIONS.DROPPED);

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    issueKey,
    planId: planIdFor(issueKey, m4PlanId, now),
    revision: 0,
    approvedBy: { accountId: actor },
    approvedAt: new Date(now).toISOString(),
    source: {
      m4PlanId,
      snapshotId: m4.snapshotId || null,
      analysisVersion: m4.metadata?.analysisVersion || null,
      strategyId: m4.data.recommendedStrategyId || null,
      openActionsProposed: actions.length,
      truncated: actions.length > LIMITS.maxItems
    },
    items,
    history: [
      historyEntry('approved', actor, now, {
        detail: `${items.length - dropped.length} planned, ${dropped.length} dropped`
      }),
      ...dropped.map(item => historyEntry('dropped', actor, now, {
        actionId: item.actionId,
        detail: item.dropReason
      }))
    ]
  };

}


/**
 * Adds actions M4 proposed after approval (new risks) to the plan.
 */
export function amendPlan(record, { m4, actionIds, edits = {}, actor, now }) {

  const existing = new Set(record.items.map(item => item.actionId));

  const byId = new Map((m4?.data?.actions || []).filter(isOpenAction).map(action => [action.id, action]));

  const requested = [...new Set(actionIds || [])];

  if (requested.length === 0) {
    throw new PlanError('INVALID_INPUT', 'Choose at least one action to add.');
  }

  const missing = requested.filter(id => !byId.has(id));

  if (missing.length > 0) {
    throw new PlanError(
      'PLAN_CHANGED',
      'Some of these actions are no longer proposed. Refresh and try again.',
      { unknownActionIds: missing.slice(0, 5) }
    );
  }

  const fresh = requested.filter(id => !existing.has(id));

  if (record.items.length + fresh.length > LIMITS.maxItems) {
    throw new PlanError('PLAN_TOO_LARGE', `A plan can hold at most ${LIMITS.maxItems} actions.`);
  }

  const risksById = new Map((m4.data.risks || []).map(risk => [risk.id, risk]));

  const added = fresh.map(id => applyEdit(
    itemFromAction(byId.get(id), risksById, { now, actor, origin: 'amendment' }),
    edits?.[id]
  ));

  return {
    ...record,
    items: [...record.items, ...added],
    history: appendHistory(record, added.map(item => historyEntry('added', actor, now, {
      actionId: item.actionId,
      detail: item.decision === DECISIONS.DROPPED ? `dropped: ${item.dropReason}` : null
    })))
  };

}


function findItem(record, actionId) {

  const item = record.items.find(entry => entry.actionId === actionId);

  if (!item) {
    throw new PlanError('ACTION_NOT_IN_PLAN', 'That action is not part of the approved plan.');
  }

  return item;

}


function replaceItem(record, next) {

  return record.items.map(item => (item.actionId === next.actionId ? next : item));

}


/**
 * Changes owner, due date, definition of done or the decision of one item.
 */
export function updatePlanItem(record, { actionId, changes = {}, actor, now }) {

  const item = findItem(record, actionId);

  const allowed = ['owner', 'dueDate', 'completionCriteria', 'decision', 'include', 'dropReason'];

  const unexpected = Object.keys(changes).filter(key => !allowed.includes(key));

  if (unexpected.length > 0 || Object.keys(changes).length === 0) {
    throw new PlanError('INVALID_INPUT', 'Nothing valid to change.');
  }

  const next = applyEdit(item, changes);

  const events = [];

  if (next.decision !== item.decision) {
    events.push(historyEntry(next.decision === DECISIONS.DROPPED ? 'dropped' : 'restored', actor, now, {
      actionId,
      detail: next.dropReason
    }));
  }

  if (next.owner?.accountId !== item.owner?.accountId) {
    events.push(historyEntry('owner-changed', actor, now, {
      actionId,
      detail: next.owner?.displayName || (next.owner ? 'assigned' : 'unassigned')
    }));
  }

  if (next.dueDate !== item.dueDate) {
    events.push(historyEntry('due-date-changed', actor, now, { actionId, detail: next.dueDate }));
  }

  if (next.completionCriteria !== item.completionCriteria) {
    events.push(historyEntry('criteria-changed', actor, now, { actionId }));
  }

  return {
    ...record,
    items: replaceItem(record, next),
    history: appendHistory(record, events)
  };

}


/**
 * Records the Jira work that tracks an item (created or linked).
 */
export function attachWork(record, { actionId, work, actor, now }) {

  const item = findItem(record, actionId);

  if (item.decision === DECISIONS.DROPPED) {
    throw new PlanError('ACTION_DROPPED', `"${item.title}" was dropped. Restore it before tracking it.`);
  }

  if (item.work && item.work.issueKey !== work.issueKey) {
    throw new PlanError(
      'ACTION_TRACKED',
      `"${item.title}" is already tracked as ${item.work.issueKey}.`,
      { actionId }
    );
  }

  const next = {
    ...item,
    work: {
      issueKey: work.issueKey,
      issueId: work.issueId || null,
      mode: work.mode,
      kind: work.kind || null,
      at: new Date(now).toISOString(),
      by: actor
    }
  };

  return {
    ...record,
    items: replaceItem(record, next),
    history: appendHistory(record, [historyEntry(work.mode === 'linked' ? 'linked' : 'created', actor, now, {
      actionId,
      detail: work.issueKey
    })])
  };

}


export function detachWork(record, { actionId, actor, now }) {

  const item = findItem(record, actionId);

  if (!item.work) {
    throw new PlanError('ACTION_NOT_TRACKED', `"${item.title}" is not tracked in Jira.`);
  }

  // Remember the released issue, so a later "Create" never re-attaches
  // the issue someone deliberately stopped tracking.
  const releasedWork = [...new Set([...(item.releasedWork || []), item.work.issueKey])].slice(-10);

  return {
    ...record,
    items: replaceItem(record, { ...item, work: null, releasedWork }),
    history: appendHistory(record, [historyEntry('unlinked', actor, now, {
      actionId,
      detail: item.work.issueKey
    })])
  };

}


export function plannedItems(record) {

  return (record?.items || []).filter(item => item.decision === DECISIONS.PLANNED);

}


export { isMustDo };
