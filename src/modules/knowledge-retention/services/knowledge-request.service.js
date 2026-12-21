/**
 * Request handling for S3 — Knowledge Retention.
 *
 * One resolver (`manageKnowledgeRetention`) with explicit operations,
 * started by a person in the panel and run as that person:
 *
 *   retain    Sign off and retain a verified outcome (and an optional
 *             post-release lesson) for future changes. Only an outcome
 *             that S2 currently marks verified can be retained; the
 *             server re-reads the plan, live Jira work and verification
 *             record, never trusting what the panel showed.
 *   withdraw  Remove a retained outcome from trusted memory, with a
 *             reason. The audit entry stays in the record.
 *
 * Security:
 *   - issue key and account id come from the Forge invocation context;
 *   - the user must be able to browse the issue, and must have edit
 *     permission to change the shared knowledge record;
 *   - a retained outcome is bound to the exact verification attempt it
 *     came from; a stale record revision returns CONFLICT;
 *   - proof content is never copied, only references already stored by S2.
 */

import {
  KNOWLEDGE_CHECKSUM_VERSION,
  KNOWLEDGE_RETENTION_VERSION,
  LIMITS,
  RETENTION_STATES
} from '../config/knowledge-retention.config.js';

import {
  KnowledgeRetentionError,
  applyRetain,
  applyWithdraw,
  buildRetainedEntry,
  cleanLesson,
  emptyRecord
} from './knowledge-model.service.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const OPERATIONS = new Set(['retain', 'withdraw']);


function failure(code, message, extra = {}) {

  return { success: false, module: 'S3', error: { code, message }, ...extra };

}


function cleanReason(value) {

  if (value === undefined || value === null) return '';

  return String(value).replace(/\r\n/g, '\n').trim().slice(0, LIMITS.maxReasonLength);

}


export function createKnowledgeRetentionRequestHandler({
  knowledgeRepository,
  jiraClient,
  loadWorkflow,
  now = () => Date.now(),
  logger = console
}) {

  if (!knowledgeRepository || !jiraClient || !loadWorkflow) {
    throw new Error('Knowledge storage, Jira client and the workflow loader are required.');
  }


  function conflict(current) {

    return failure(
      'CONFLICT',
      'Someone else changed the retained knowledge in the meantime. The latest state has been loaded; check it and try again.',
      { revision: current?.revision ?? 0 }
    );

  }


  async function actorFor(accountId) {

    try {
      const me = await jiraClient.getMyself();
      return {
        accountId,
        displayName: me?.accountId === accountId ? me.displayName || null : null
      };
    } catch {
      return { accountId, displayName: null };
    }

  }


  async function changeSummaryFor(issueKey) {

    if (typeof jiraClient.getIssue !== 'function') return null;

    try {
      const issue = await jiraClient.getIssue(issueKey, 'summary');
      return issue?.summary || null;
    } catch {
      return null;
    }

  }


  async function workflowContext(issueKey) {

    const workflow = await loadWorkflow(issueKey);

    if (!workflow?.S1?.record) {
      throw new KnowledgeRetentionError('NO_APPROVED_PLAN', 'No mitigation plan has been approved for this change.');
    }

    if (!workflow.S2) {
      throw new KnowledgeRetentionError('VERIFICATION_UNAVAILABLE', 'Verification is not available for this change right now.');
    }

    if (!workflow.S3) {
      throw new KnowledgeRetentionError('KNOWLEDGE_UNAVAILABLE', 'Knowledge retention is not available for this change right now.');
    }

    return workflow;

  }


  async function save(issueKey, next, expectedRevision) {

    const saved = await knowledgeRepository.save(issueKey, next, expectedRevision);

    return saved.saved
      ? { saved: true, record: saved.record }
      : { saved: false, response: conflict(saved.current) };

  }


  async function retain(request, issueKey, accountId) {

    const payload = request.payload || {};

    if (payload.signOff !== true) {
      return failure(
        'SIGN_OFF_REQUIRED',
        'Confirm that you reviewed this verified outcome and agree to retain it for future changes.'
      );
    }

    const rawLesson = payload.lesson === undefined || payload.lesson === null
      ? ''
      : String(payload.lesson).replace(/\r\n/g, '\n').trim();

    if (rawLesson.length > LIMITS.maxLessonLength) {
      return failure('LESSON_TOO_LONG', `Keep the lesson under ${LIMITS.maxLessonLength} characters.`);
    }

    const lesson = cleanLesson(rawLesson);

    const workflow = await workflowContext(issueKey);

    const item = (workflow.S1.record.items || []).find(entry => entry.actionId === payload.actionId);

    if (!item) {
      throw new KnowledgeRetentionError('ACTION_NOT_FOUND', 'That action is not part of the approved plan.');
    }

    if (item.decision === 'dropped') {
      throw new KnowledgeRetentionError('ACTION_DROPPED', `"${item.title}" was dropped from the plan; an accepted risk cannot be retained as a verified outcome.`);
    }

    const derived = workflow.S2.items?.[item.actionId] || null;

    // The verified-only gate: S2 must currently consider this action
    // verified, with a verified attempt against its current work item.
    if (
      !derived ||
      derived.state !== 'verified' ||
      derived.attempt?.outcome !== 'verified'
    ) {
      return failure(
        'NOT_VERIFIED',
        derived?.reasons?.[0] || `"${item.title}" is not verified, so it cannot be retained. Only a verified outcome can be kept as trusted knowledge.`,
        { state: derived?.state || null }
      );
    }

    if (!workflow.S3.storageAvailable) {
      return failure('STORAGE_UNAVAILABLE', 'Retained knowledge could not be loaded, so nothing was changed. Try again.');
    }

    const record = workflow.S3.record;

    const currentRevision = record?.revision ?? 0;

    if (currentRevision !== (payload.revision ?? 0)) {
      return conflict(record);
    }

    const nowIso = new Date(now()).toISOString();

    const actor = await actorFor(accountId);

    const issueSummary = await changeSummaryFor(issueKey);

    const entry = buildRetainedEntry({
      issueKey,
      issueSummary,
      item,
      derived,
      attempt: derived.attempt,
      lesson,
      actor,
      nowIso
    });

    if (entry.verification.attemptId !== derived.attempt.id) {
      return failure('NOT_VERIFIED', 'The verification attempt could not be confirmed; nothing was changed.');
    }

    const next = record || emptyRecord(issueKey, nowIso);

    const result = applyRetain(next, entry, { actor, nowIso });

    if (!result.changed) {

      // If the record was read through the legacy checksum path, rewrite
      // it with the canonical checksum so future reads verify normally.
      if (record && record.checksumVersion !== KNOWLEDGE_CHECKSUM_VERSION) {
        const migrated = await save(issueKey, result.record, currentRevision);
        if (!migrated.saved) return migrated.response;
        return {
          success: true,
          module: 'S3',
          revision: migrated.record.revision,
          actionId: item.actionId,
          outcomeId: result.entry.id,
          alreadyRetained: true,
          message: `"${item.title}" is already retained for future changes.`
        };
      }

      return {
        success: true,
        module: 'S3',
        revision: result.record.revision ?? currentRevision,
        actionId: item.actionId,
        outcomeId: result.entry.id,
        alreadyRetained: true,
        message: `"${item.title}" is already retained for future changes.`
      };
    }

    const saved = await save(issueKey, result.record, currentRevision);

    if (!saved.saved) return saved.response;

    return {
      success: true,
      module: 'S3',
      revision: saved.record.revision,
      actionId: item.actionId,
      outcomeId: result.entry.id,
      alreadyRetained: false,
      message: `"${item.title}" is retained for future changes.`
    };

  }


  async function withdraw(request, issueKey, accountId) {

    const payload = request.payload || {};

    const reason = cleanReason(payload.reason);

    if (reason.length < 3) {
      return failure('REASON_REQUIRED', 'Say why the retained outcome is withdrawn.');
    }

    const workflow = await workflowContext(issueKey);

    if (!workflow.S3.storageAvailable) {
      return failure('STORAGE_UNAVAILABLE', 'Retained knowledge could not be loaded, so nothing was changed. Try again.');
    }

    const record = workflow.S3.record;

    if (!record) {
      return failure('NOTHING_TO_WITHDRAW', 'There is no retained outcome for this action.');
    }

    const currentRevision = record.revision ?? 0;

    if (currentRevision !== (payload.revision ?? 0)) {
      return conflict(record);
    }

    const nowIso = new Date(now()).toISOString();

    const actor = await actorFor(accountId);

    const result = applyWithdraw(record, {
      actionId: payload.actionId,
      reason,
      actor,
      nowIso
    });

    if (!result.changed) {
      return {
        success: true,
        module: 'S3',
        revision: currentRevision,
        actionId: payload.actionId,
        alreadyWithdrawn: true,
        message: 'This retained outcome was already withdrawn.'
      };
    }

    const saved = await save(issueKey, result.record, currentRevision);

    if (!saved.saved) return saved.response;

    return {
      success: true,
      module: 'S3',
      revision: saved.record.revision,
      actionId: payload.actionId,
      alreadyWithdrawn: false,
      message: `The retained outcome "${result.entry.actionTitle}" was withdrawn.`
    };

  }


  const HANDLERS = { retain, withdraw };


  return async function handleKnowledgeRetentionRequest(request) {

    const issueKey = request?.context?.extension?.issue?.key;

    const accountId = request?.context?.accountId;

    const operation = request?.payload?.operation;

    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      return failure('ISSUE_CONTEXT_UNAVAILABLE', 'Jira issue context unavailable.');
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      return failure('AUTHENTICATION_REQUIRED', 'Authenticated account context unavailable.');
    }

    if (!OPERATIONS.has(operation)) {
      return failure('INVALID_OPERATION', 'Unknown knowledge retention operation.');
    }

    try {

      let access = null;

      try {
        access = await jiraClient.getPermissions(issueKey);
      } catch {
        access = null;
      }

      if (!access || !access.browse) {
        return failure('PERMISSIONS_UNAVAILABLE', 'Your Jira permissions for this issue could not be checked, so nothing was changed.');
      }

      if (!access.edit) {
        return failure('FORBIDDEN', 'You need permission to edit this issue to retain or withdraw verified outcomes.');
      }

      return await HANDLERS[operation](request, issueKey, accountId);

    } catch (error) {

      if (error instanceof KnowledgeRetentionError) {
        return failure(error.code, error.message);
      }

      logger.error?.('[ChangeLens S3] Knowledge retention operation failed.', operation, error?.message);

      return failure('OPERATION_FAILED', 'The knowledge retention request could not be completed. Nothing was changed; try again.');

    }

  };

}
