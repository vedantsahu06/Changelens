/**
 * Loads the S1 + S2 workflow state for one change.
 *
 * Wraps the S1 loader (approved plan, live Jira work, permissions) and
 * adds the verification record, re-checks its proof as the current user
 * and derives the verification state of every planned action.
 *
 * The verification state is also written into the plan tracking that M4
 * reads (tracking.actions[id].verification), so M4, S1, S2 and M5 agree:
 * finished work counts as mitigating its risk only once it is verified.
 *
 * Loading never fails an analysis. If the verification record cannot be
 * read, nothing is treated as verified (the safe direction) and a warning
 * says so.
 */

import {
  VERIFICATION_STATES,
  VERIFICATION_STATE_LABELS
} from '../config/verification.config.js';

import {
  currentAttempt,
  deriveVerification
} from './verification-model.service.js';

import { checkStoredProofs } from './proof.service.js';


function liveWorkByKey(s1) {

  const byKey = new Map();

  for (const live of Object.values(s1?.work || {})) {
    if (live?.key) byKey.set(live.key, live);
  }

  return byKey;

}


/**
 * Derived verification for every planned action of the plan.
 */
export function deriveAll({ s1, record, proofStatus }) {

  const items = {};

  for (const item of s1?.record?.items || []) {

    const derived = deriveVerification({
      item,
      live: s1.work?.[item.actionId] || null,
      entry: record?.entries?.[item.actionId] || null,
      proofStatus
    });

    if (derived) items[item.actionId] = derived;

  }

  return items;

}


/**
 * Adds each action's verification state to S1's tracking summary.
 */
export function withVerification(tracking, items) {

  if (!tracking?.actions) return tracking;

  const actions = {};

  for (const [actionId, entry] of Object.entries(tracking.actions)) {

    const derived = items[actionId];

    actions[actionId] = derived
      ? {
          ...entry,
          verification: {
            state: derived.state,
            label: derived.label,
            reason: derived.reasons[0] || null
          }
        }
      : entry;

  }

  return { ...tracking, actions, verificationActive: true };

}


export function createVerificationWorkflowLoader({
  loadMitigation,
  verificationRepository,
  jiraClient,
  confluenceClient,
  now = () => Date.now(),
  logger = console
}) {

  return async function loadWorkflow(issueKey) {

    const base = await loadMitigation(issueKey);

    if (!base?.S1) return { ...base, S2: null };

    const warnings = [];

    let record = null;

    let storageAvailable = true;

    try {
      record = await verificationRepository.get(issueKey);
    } catch (error) {
      storageAvailable = false;
      logger.warn?.('[ChangeLens S2] Verification record unavailable.', error?.message);
      warnings.push({
        code: 'VERIFICATION_STORAGE_UNAVAILABLE',
        message: 'Recorded verifications could not be loaded, so no action is counted as verified.'
      });
    }


    // Re-check proofs as the current user before any of them are shown.
    // Evidence includes the full verification trail, including superseded
    // and withdrawn attempts, so every stored proof in that trail must be
    // checked - not only the proofs of the attempt that currently counts.
    // Current-attempt proofs are listed first so they are never dropped by
    // the bounded proof-check cap.

    const workByKey = liveWorkByKey(base.S1);

    const currentProofs = [];
    const historicalProofs = [];

    for (const item of base.S1.record.items || []) {

      const entry = record?.entries?.[item.actionId];

      const current = currentAttempt(entry, item.work?.issueKey || null);

      for (const proof of current?.proofs || []) currentProofs.push(proof);

      for (const attempt of entry?.attempts || []) {

        if (attempt === current) continue;

        for (const proof of attempt?.proofs || []) historicalProofs.push(proof);

      }

    }

    const proofs = [...currentProofs, ...historicalProofs];

    let proofStatus = new Map();

    if (proofs.length > 0) {
      try {
        const checked = await checkStoredProofs(proofs, { workByKey, jiraClient, confluenceClient });
        proofStatus = checked.status;
        warnings.push(...checked.warnings);
      } catch (error) {
        logger.warn?.('[ChangeLens S2] Proof could not be re-checked.', error?.message);
        warnings.push({ code: 'PROOF_CHECK_UNAVAILABLE', message: 'Recorded proof could not be re-checked.' });
      }
    }


    let items = deriveAll({ s1: base.S1, record, proofStatus });

    if (!storageAvailable) {
      // Without the record nothing can be shown as verified.
      items = Object.fromEntries(Object.entries(items).map(([actionId, derived]) => [
        actionId,
        derived.state === VERIFICATION_STATES.VERIFIED || derived.state === VERIFICATION_STATES.STALE
          ? { ...derived, state: VERIFICATION_STATES.READY, label: VERIFICATION_STATE_LABELS.ready }
          : derived
      ]));
    }

    const access = {
      ...base.access,
      canVerify: Boolean(base.access?.canApprove)
    };

    return {
      ...base,
      access,
      S1: { ...base.S1, tracking: withVerification(base.S1.tracking, items) },
      S2: {
        record,
        items,
        proofStatus: Object.fromEntries(proofStatus),
        storageAvailable,
        now: new Date(now()).toISOString(),
        warnings
      }
    };

  };

}
