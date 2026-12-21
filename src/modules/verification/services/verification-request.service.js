/**
 * Request handling for S2 — Verification Engine.
 *
 * One resolver (`manageVerification`) with explicit operations, each
 * started by a person in the panel and run as that person:
 *
 *   verify       Record the outcome of a finished action: "verified" (it
 *                meets its definition of done; needs proof and an
 *                explicit confirmation of the criteria) or "failed" (it
 *                does not; needs a reason). Failed sends the action back
 *                to the plan for reassessment.
 *   revoke       Withdraw the verification that currently counts, with a
 *                reason. The attempt stays in the audit trail.
 *   check-proof  Check one proof before it is added (exists, visible to
 *                you) and return how it will be shown.
 *
 * Every operation re-reads the plan, the live Jira work and the recorded
 * verifications on the server: what the panel shows is never trusted.
 * Identity and issue come from the Forge context. A verification states
 * the record revision it was made against; a stale revision returns
 * CONFLICT. Rovo has no write access to verification.
 */

import {
  LIMITS,
  OUTCOMES,
  POLICY,
  VERIFIABLE_STATES
} from '../config/verification.config.js';

import {
  VerificationError,
  emptyRecord,
  recordAttempt,
  revokeAttempt
} from './verification-model.service.js';

import { normalizeProofs } from './proof.service.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const OPERATIONS = new Set(['verify', 'revoke', 'check-proof']);


function failure(code, message, extra = {}) {

  return { success: false, module: 'S2', error: { code, message }, ...extra };

}


function cleanText(value, max) {

  if (value === undefined || value === null) return '';

  return String(value).replace(/\r\n/g, '\n').trim().slice(0, max);

}


export function createVerificationRequestHandler({
  verificationRepository,
  jiraClient,
  confluenceClient,
  loadWorkflow,
  now = () => Date.now(),
  logger = console
}) {

  if (!verificationRepository || !jiraClient || !confluenceClient || !loadWorkflow) {
    throw new Error('Verification storage, Jira and Confluence clients and the workflow loader are required.');
  }


  function conflict(current) {

    return failure(
      'CONFLICT',
      'Someone else recorded a verification in the meantime. The latest state has been loaded; check it and try again.',
      { revision: current?.revision ?? 0 }
    );

  }


  async function context(issueKey, actionId) {

    const workflow = await loadWorkflow(issueKey);

    if (!workflow?.S1?.record) {
      throw new VerificationError('NO_APPROVED_PLAN', 'No mitigation plan has been approved for this change.');
    }

    if (!workflow.S2) {
      throw new VerificationError('VERIFICATION_UNAVAILABLE', 'Verification is not available for this change right now.');
    }

    const item = (workflow.S1.record.items || []).find(entry => entry.actionId === actionId);

    if (!item) {
      throw new VerificationError('ACTION_NOT_FOUND', 'That action is not part of the approved plan.');
    }

    if (item.decision === 'dropped') {
      throw new VerificationError('ACTION_DROPPED', `"${item.title}" was dropped from the plan; an accepted risk cannot be verified.`);
    }

    return {
      workflow,
      item,
      live: workflow.S1.work?.[actionId] || null,
      derived: workflow.S2.items?.[actionId] || null
    };

  }


  async function actorFor(accountId) {

    try {
      const me = await jiraClient.getMyself();
      return { accountId, displayName: me?.accountId === accountId ? me.displayName || null : null };
    } catch {
      return { accountId, displayName: null };
    }

  }


  async function save(issueKey, next, expectedRevision) {

    const saved = await verificationRepository.save(issueKey, next, expectedRevision);

    return saved.saved ? { saved: true, record: saved.record } : { saved: false, response: conflict(saved.current) };

  }


  // -------------------------------------------------------------------

  async function verify(request, issueKey, accountId, access) {

    if (!access.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to record verification.');
    }

    const payload = request.payload || {};

    const outcome = payload.outcome;

    if (outcome !== OUTCOMES.VERIFIED && outcome !== OUTCOMES.FAILED) {
      return failure('INVALID_OUTCOME', 'Choose whether the action passed or failed verification.');
    }

    const note = cleanText(payload.note, LIMITS.maxNoteLength);

    const failureReason = cleanText(payload.failureReason, LIMITS.maxReasonLength);

    if (outcome === OUTCOMES.FAILED && failureReason.length < 3) {
      return failure('REASON_REQUIRED', 'Say what did not meet the definition of done, so the plan can be reassessed.');
    }

    if (outcome === OUTCOMES.VERIFIED && payload.criteriaConfirmed !== true) {
      return failure('CRITERIA_NOT_CONFIRMED', 'Confirm that the outcome meets the definition of done.');
    }

    const { workflow, item, live, derived } = await context(issueKey, payload.actionId);

    if (!workflow.S2.storageAvailable) {
      return failure('STORAGE_UNAVAILABLE', 'Recorded verifications could not be loaded, so nothing was changed. Try again.');
    }

    const record = workflow.S2.record;

    if ((record?.revision ?? 0) !== (payload.revision ?? 0)) {
      return conflict(record);
    }

    if (!derived || !VERIFIABLE_STATES.has(derived.state)) {
      return failure(
        'NOT_VERIFIABLE',
        derived?.reasons?.[0] || `"${item.title}" cannot be verified yet.`,
        { state: derived?.state || null }
      );
    }

    if (
      !POLICY.allowSelfVerification &&
      live?.assignee?.accountId &&
      live.assignee.accountId === accountId
    ) {
      return failure('SELF_VERIFICATION_NOT_ALLOWED', 'Someone other than the assignee has to verify this work.');
    }

    const { proofs, errors } = await normalizeProofs(payload.proofs, {
      changeKey: issueKey,
      workKey: item.work.issueKey,
      live,
      jiraClient,
      confluenceClient
    });

    if (errors.length > 0) {
      return failure('PROOF_INVALID', errors[0], { details: errors });
    }

    if (outcome === OUTCOMES.VERIFIED && proofs.length < POLICY.minProofs) {
      return failure('PROOF_REQUIRED', 'Add proof a reviewer can open: a file on the work item, a test run, a page or a link.');
    }

    const nowIso = new Date(now()).toISOString();

    const actor = await actorFor(accountId);

    const { record: next, attempt } = recordAttempt(record || emptyRecord(issueKey, nowIso), {
      item,
      live,
      outcome,
      proofs,
      note,
      failureReason,
      actor,
      planId: workflow.S1.record.planId,
      nowIso
    });

    const saved = await save(issueKey, next, record?.revision ?? 0);

    if (!saved.saved) return saved.response;

    return {
      success: true,
      module: 'S2',
      revision: saved.record.revision,
      outcome,
      actionId: item.actionId,
      selfVerified: attempt.selfVerified,
      message: outcome === OUTCOMES.VERIFIED
        ? `"${item.title}" is verified.${attempt.selfVerified ? ' You did this work yourself, so a second reviewer is recommended.' : ''}`
        : `"${item.title}" failed verification. Reassess it in the mitigation plan.`
    };

  }


  async function revoke(request, issueKey, accountId, access) {

    if (!access.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to change verification.');
    }

    const payload = request.payload || {};

    const reason = cleanText(payload.reason, LIMITS.maxReasonLength);

    if (reason.length < 3) {
      return failure('REASON_REQUIRED', 'Say why the verification is withdrawn.');
    }

    const { workflow, item } = await context(issueKey, payload.actionId);

    if (!workflow.S2.storageAvailable) {
      return failure('STORAGE_UNAVAILABLE', 'Recorded verifications could not be loaded, so nothing was changed. Try again.');
    }

    const record = workflow.S2.record;

    if ((record?.revision ?? 0) !== (payload.revision ?? 0)) {
      return conflict(record);
    }

    if (!record) {
      return failure('NOTHING_TO_REVOKE', 'There is no verification to withdraw for this action.');
    }

    const nowIso = new Date(now()).toISOString();

    const next = revokeAttempt(record, { item, reason, actor: await actorFor(accountId), nowIso });

    const saved = await save(issueKey, next, record.revision);

    if (!saved.saved) return saved.response;

    return {
      success: true,
      module: 'S2',
      revision: saved.record.revision,
      actionId: item.actionId,
      message: `The verification of "${item.title}" was withdrawn.`
    };

  }


  async function checkProof(request, issueKey) {

    const payload = request.payload || {};

    const { item, live } = await context(issueKey, payload.actionId);

    const { proofs, errors } = await normalizeProofs([payload.proof], {
      changeKey: issueKey,
      workKey: item.work?.issueKey || null,
      live,
      jiraClient,
      confluenceClient
    });

    if (errors.length > 0) {
      return failure('PROOF_INVALID', errors[0]);
    }

    return { success: true, module: 'S2', proof: proofs[0] };

  }


  const HANDLERS = { verify, revoke, 'check-proof': checkProof };


  return async function handleVerificationRequest(request) {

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
      return failure('INVALID_OPERATION', 'Unknown verification operation.');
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

      return await HANDLERS[operation](request, issueKey, accountId, access);

    } catch (error) {

      if (error instanceof VerificationError) {
        return failure(error.code, error.message);
      }

      logger.error?.('[ChangeLens S2] Verification operation failed.', operation, error?.message);

      return failure('OPERATION_FAILED', 'The verification could not be recorded. Nothing was changed; try again.');

    }

  };

}
