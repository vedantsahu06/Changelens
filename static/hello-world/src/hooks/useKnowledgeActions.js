import {
  useState,
  useCallback,
  useRef
} from 'react';

import { invoke, router } from '@forge/bridge';

import { operationMessage } from '../utils/knowledgeSelectors';


/**
 * Runs S3 — Knowledge Retention operations (retain, withdraw) through the
 * manageKnowledgeRetention resolver.
 *
 * A retained or withdrawn outcome changes what future analyses can reuse,
 * so every success (and every conflict with someone else's change) calls
 * `onChanged` to reload the whole analysis. One operation runs at a time.
 */
export function useKnowledgeActions(onChanged) {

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
      response = await invoke('manageKnowledgeRetention', { operation, ...payload });
    } catch {
      response = {
        success: false,
        error: { message: 'ChangeLens could not be reached. Nothing was changed; try again.' }
      };
    }

    running.current = false;

    setBusy(null);

    if (response?.success) {

      setNotice({ tone: 'success', text: operationMessage(response) });

      await onChanged?.();

    } else {

      setNotice({ tone: 'danger', text: operationMessage(response) });

      if (['CONFLICT', 'NOT_VERIFIED', 'NO_APPROVED_PLAN', 'NOTHING_TO_WITHDRAW'].includes(response?.error?.code)) {
        await onChanged?.();
      }

    }

    return response;

  }, [onChanged]);


  const openIssue = useCallback(issueKey => {

    router.open(`/browse/${encodeURIComponent(issueKey)}`).catch(() => {});

  }, []);


  const openProof = useCallback(proof => {

    const target = proof.kind === 'jira' || proof.kind === 'attachment'
      ? `/browse/${encodeURIComponent(proof.issueKey || proof.ref)}`
      : proof.url;

    if (target) router.open(target).catch(() => {});

  }, []);


  return {
    busy,
    notice,
    clearNotice: () => setNotice(null),
    run,
    openIssue,
    openProof
  };

}
