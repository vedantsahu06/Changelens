import {
  useState,
  useCallback,
  useRef
} from 'react';

import { invoke, router } from '@forge/bridge';

import { operationMessage } from '../utils/verificationSelectors';


/**
 * Runs S2 — Verification Engine operations (verify, revoke, check-proof)
 * through the manageVerification resolver.
 *
 * A recorded or withdrawn verification changes what M4 counts as done and
 * the release verdict, so every success (and every conflict with someone
 * else's change) calls `onChanged` to reload the whole analysis. One
 * operation runs at a time.
 */
export function useVerificationActions(onChanged) {

  const [busy, setBusy] = useState(null);

  const [notice, setNotice] = useState(null);

  const running = useRef(false);


  const run = useCallback(async (operation, payload = {}, { actionId = null } = {}) => {

    if (running.current) return null;

    running.current = true;

    setBusy({ operation, actionId });

    setNotice(null);

    let response;

    try {
      response = await invoke('manageVerification', { operation, ...payload });
    } catch {
      response = { success: false, error: { message: 'ChangeLens could not be reached. Nothing was changed; try again.' } };
    }

    running.current = false;

    setBusy(null);

    if (response?.success) {

      setNotice({ tone: response.selfVerified ? 'warning' : 'success', text: operationMessage(response) });

      await onChanged?.();

    } else {

      setNotice({ tone: 'danger', text: operationMessage(response) });

      if (['CONFLICT', 'NOT_VERIFIABLE', 'NO_APPROVED_PLAN'].includes(response?.error?.code)) {
        await onChanged?.();
      }

    }

    return response;

  }, [onChanged]);


  const checkProof = useCallback(async (actionId, proof) => {

    try {
      return await invoke('manageVerification', { operation: 'check-proof', actionId, proof });
    } catch {
      return { success: false, error: { message: 'ChangeLens could not be reached; try again.' } };
    }

  }, []);


  const openProof = useCallback(proof => {

    const target = proof.kind === 'jira' || proof.kind === 'attachment'
      ? `/browse/${encodeURIComponent(proof.issueKey || proof.ref)}`
      : proof.url;

    if (target) router.open(target).catch(() => {});

  }, []);


  const openIssue = useCallback(issueKey => {

    router.open(`/browse/${encodeURIComponent(issueKey)}`).catch(() => {});

  }, []);


  return {
    busy,
    notice,
    clearNotice: () => setNotice(null),
    run,
    checkProof,
    openProof,
    openIssue
  };

}
