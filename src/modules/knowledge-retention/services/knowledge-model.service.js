/**
 * Retention rules for S3 — Knowledge Retention (pure functions).
 *
 * Turns one S2-verified plan action into a retained knowledge entry, and
 * applies retain / withdraw changes to a per-issue record. Nothing here
 * performs I/O; the request handler validates permissions and the live
 * verification state before calling these functions.
 */

import { createHash } from 'node:crypto';

import {
  KNOWLEDGE_SCHEMA_VERSION,
  LIMITS,
  RETENTION_STATES
} from '../config/knowledge-retention.config.js';

import {
  detectMechanisms,
  detectTechnologies
} from '../../incident-memory/services/text-analysis.service.js';


export class KnowledgeRetentionError extends Error {

  constructor(code, message) {

    super(message);

    this.name = 'KnowledgeRetentionError';

    this.code = code;

  }

}


/**
 * Deterministic, URL-safe identifier for one verified action's outcome.
 * It is derived from the source change and the action, so retaining the
 * same action again (for example after a retry) finds the same entry.
 */
export function knowledgeOutcomeId(issueKey, actionId) {

  const digest = createHash('sha256')
    .update(`${issueKey}|${actionId}`)
    .digest('hex')
    .slice(0, 16);

  return `S3:outcome:${digest}`;

}


export function knowledgeEvidenceId(issueKey, actionId) {

  return `S3:evidence:outcome:${knowledgeOutcomeId(issueKey, actionId).replace(/^S3:outcome:/, '')}`;

}


function clip(value, max) {

  if (value === undefined || value === null) return null;

  const text = String(value).replace(/\s+/g, ' ').trim();

  if (!text) return null;

  return text.length > max ? `${text.slice(0, max - 1)}…` : text;

}


function actorRef(actor) {

  return {
    accountId: actor?.accountId || null,
    displayName: actor?.displayName || null
  };

}


function appendHistory(history, event) {

  return [...(history || []), event].slice(-LIMITS.maxHistory);

}


export function cleanLesson(value) {

  if (value === undefined || value === null) return null;

  const text = String(value).replace(/\r\n/g, '\n').trim();

  if (!text) return null;

  return text.slice(0, LIMITS.maxLessonLength);

}


export function emptyRecord(issueKey, nowIso) {

  return {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    module: 'S3',
    issueKey,
    entries: {},
    history: [],
    createdAt: nowIso,
    updatedAt: nowIso
  };

}


/**
 * Proof references kept with a retained outcome. Only references and the
 * title already recorded by S2 are stored; proof content is never copied.
 */
function proofRefs(attempt) {

  return (attempt?.proofs || []).slice(0, 8).map(proof => ({
    kind: proof.kind,
    ref: proof.ref,
    ...(proof.issueKey ? { issueKey: proof.issueKey } : {}),
    ...(proof.title ? { title: clip(proof.title, LIMITS.maxTitleLength) } : {}),
    ...(proof.detail ? { detail: clip(proof.detail, LIMITS.maxDetailLength) } : {}),
    ...(proof.external ? { external: true } : {})
  }));

}


/**
 * Builds the entry written to the knowledge store for one verified action.
 *
 * @param {object} params
 * @param {string} params.issueKey      Source change (the Jira issue).
 * @param {string|null} params.issueSummary Summary of the source change.
 * @param {object} params.item          S1 approved plan item.
 * @param {object} params.derived       S2 derived verification item.
 * @param {object} params.attempt       S2 verification attempt that counts.
 * @param {string|null} params.lesson   Optional post-release lesson.
 * @param {object} params.actor         Person signing off (Forge context).
 * @param {string} params.nowIso
 */
export function buildRetainedEntry({
  issueKey,
  issueSummary = null,
  item,
  derived,
  attempt,
  lesson = null,
  actor,
  nowIso
}) {

  const text = [
    item?.title,
    item?.description,
    item?.completionCriteria,
    item?.expectedEvidence,
    ...(item?.riskTitles || []),
    lesson
  ].filter(Boolean).join('\n');

  const risks = {
    riskIds: item?.riskIds || [],
    riskTitles: (item?.riskTitles || []).slice(0, 5),
    riskSeverity: item?.riskSeverity || null
  };

  return {
    id: knowledgeOutcomeId(issueKey, item.actionId),
    sourceIssueKey: issueKey,
    sourceIssueSummary: clip(issueSummary, LIMITS.maxTitleLength),
    actionId: item.actionId,
    actionTitle: clip(item.title, LIMITS.maxTitleLength),
    actionType: item.type || null,
    actionPhase: item.phase || null,
    actionPriority: item.priority || null,
    mustDo: Boolean(item.mustDo),
    riskIds: risks.riskIds,
    riskTitles: risks.riskTitles,
    riskSeverity: risks.riskSeverity,
    evidenceRefs: (item.evidenceRefs || []).slice(0, 20),
    entityIds: (item.entityIds || []).slice(0, 20),
    completionCriteria: clip(item.completionCriteria, LIMITS.maxReasonLength),
    expectedEvidence: clip(item.expectedEvidence, LIMITS.maxDetailLength),
    owner: item.owner?.accountId
      ? { accountId: item.owner.accountId, displayName: item.owner.displayName || null }
      : null,
    work: item.work
      ? {
          issueKey: item.work.issueKey || null,
          summary: clip(item.work.summary, LIMITS.maxTitleLength)
        }
      : null,
    verification: {
      attemptId: attempt?.id || derived?.attempt?.id || null,
      outcome: 'verified',
      at: attempt?.at || derived?.attempt?.at || null,
      by: attempt?.by || derived?.attempt?.by || null,
      selfVerified: Boolean(attempt?.selfVerified ?? derived?.attempt?.selfVerified),
      note: clip(attempt?.note || derived?.attempt?.note, LIMITS.maxLessonLength),
      criteriaFingerprint: attempt?.criteriaFingerprint || null,
      workKey: attempt?.workKey || item?.work?.issueKey || null,
      workResolution: attempt?.workResolution || null,
      proofs: proofRefs(attempt || derived?.attempt)
    },
    mitigation: {
      planId: attempt?.planId || null,
      owner: item.owner?.accountId
        ? { accountId: item.owner.accountId, displayName: item.owner.displayName || null }
        : null
    },
    mechanisms: detectMechanisms(text),
    technologies: detectTechnologies(text),
    lesson: cleanLesson(lesson),
    signOff: {
      confirmed: true,
      by: actorRef(actor),
      at: nowIso
    },
    retainedAt: nowIso,
    retainedBy: actorRef(actor),
    status: RETENTION_STATES.RETAINED,
    withdrawn: null,
    updatedAt: nowIso
  };

}


/**
 * Adds or refreshes a retained entry.
 *
 * Repeating the exact same request is idempotent: it returns the existing
 * entry and `changed: false`, so an interrupted retry never adds a second
 * history event or increments the revision. A new verification attempt or
 * an edited lesson updates the matching action's entry.
 */
export function applyRetain(record, entry, { actor, nowIso }) {

  const existing = record?.entries?.[entry.actionId] || null;

  if (
    existing &&
    existing.status === RETENTION_STATES.RETAINED &&
    existing.verification?.attemptId === entry.verification?.attemptId &&
    (existing.lesson || null) === (entry.lesson || null) &&
    existing.signOff?.by?.accountId === entry.signOff?.by?.accountId
  ) {
    return {
      record,
      changed: false,
      alreadyRetained: true,
      entry: existing
    };
  }

  if (
    !existing &&
    Object.keys(record?.entries || {}).length >= LIMITS.maxEntriesPerIssue
  ) {
    throw new KnowledgeRetentionError(
      'ENTRY_LIMIT_REACHED',
      `This change already has ${LIMITS.maxEntriesPerIssue} retained outcomes, the maximum allowed.`
    );
  }

  const next = {
    ...record,
    entries: {
      ...(record.entries || {}),
      [entry.actionId]: {
        ...entry,
        // Keep the original creation time when an existing entry is updated.
        retainedAt: existing?.retainedAt || entry.retainedAt,
        createdAt: existing?.createdAt || entry.retainedAt
      }
    },
    history: appendHistory(record.history, {
      at: nowIso,
      event: existing ? 'updated' : 'retained',
      actionId: entry.actionId,
      title: entry.actionTitle,
      workKey: entry.work?.issueKey || null,
      by: actorRef(actor),
      lesson: Boolean(entry.lesson)
    }),
    updatedAt: nowIso
  };

  return {
    record: next,
    changed: true,
    alreadyRetained: false,
    entry: next.entries[entry.actionId]
  };

}


/**
 * Withdraws a retained outcome with a reason. The entry and the audit
 * history stay in the record; future analyses stop using it.
 */
export function applyWithdraw(record, { actionId, reason, actor, nowIso }) {

  const existing = record?.entries?.[actionId];

  if (!existing) {
    throw new KnowledgeRetentionError(
      'NOTHING_TO_WITHDRAW',
      'There is no retained outcome for this action.'
    );
  }

  if (existing.status === RETENTION_STATES.WITHDRAWN) {
    return {
      record,
      changed: false,
      alreadyWithdrawn: true,
      entry: existing
    };
  }

  const withdrawn = {
    by: actorRef(actor),
    at: nowIso,
    reason
  };

  const updated = {
    ...existing,
    status: RETENTION_STATES.WITHDRAWN,
    withdrawn,
    updatedAt: nowIso
  };

  const next = {
    ...record,
    entries: {
      ...record.entries,
      [actionId]: updated
    },
    history: appendHistory(record.history, {
      at: nowIso,
      event: 'withdrawn',
      actionId,
      title: existing.actionTitle,
      workKey: existing.work?.issueKey || null,
      reason,
      by: actorRef(actor)
    }),
    updatedAt: nowIso
  };

  return {
    record: next,
    changed: true,
    alreadyWithdrawn: false,
    entry: updated
  };

}


export function activeEntries(record) {

  return Object.values(record?.entries || {})
    .filter(entry => entry?.status === RETENTION_STATES.RETAINED);

}


export function entryRetainedBy(entry) {

  return entry?.retainedBy?.displayName || null;

}
