import {
  useState,
  useCallback,
  useRef
} from 'react';

import { invoke, router } from '@forge/bridge';

import {
  operationMessage,
  describeCreateResult
} from '../utils/mitigationSelectors';


/**
 * Runs S1 — Mitigation Management operations (approve, edit, create Jira
 * work, link, unlink, withdraw) through the manageMitigationPlan
 * resolver.
 *
 * Every successful change, and every conflict with someone else's change,
 * calls `onChanged` so the panel reloads the plan together with M4's
 * coverage and M5's verdict. Only one operation runs at a time; `busy`
 * names it (and the action it is for), so buttons can show progress and
 * a double click cannot send the same change twice.
 */
export function useMitigationActions(onChanged) {

  const [busy, setBusy] = useState(null);

  const [notice, setNotice] = useState(null);

  const running = useRef(false);


  const run = useCallback(async (operation, payload = {}, { actionId = null, success = null } = {}) => {

    if (running.current) return null;

    running.current = true;

    setBusy({ operation, actionId });

    setNotice(null);

    let response;

    try {

      response = await invoke('manageMitigationPlan', { operation, ...payload });

    } catch {

      response = { success: false, error: { message: 'ChangeLens could not be reached. Nothing was changed; try again.' } };

    }

    running.current = false;

    setBusy(null);

    if (response?.success) {

      const creates = operation === 'create-work' || operation === 'rework-item';

      const text = creates
        ? describeCreateResult(response)
        : success;

      const hasProblems = creates && ((response.failed || []).length > 0 || (response.notes || []).length > 0);

      if (text) setNotice({ tone: hasProblems ? 'warning' : 'success', text });

      await onChanged?.();

    } else {

      setNotice({ tone: 'danger', text: operationMessage(response) });

      // Someone else changed the plan, or it changed underneath: reload so
      // the user acts on the current version.
      if (['CONFLICT', 'PLAN_CHANGED', 'PLAN_EXISTS', 'NO_APPROVED_PLAN'].includes(response?.error?.code)) {
        await onChanged?.();
      }

    }

    return response;

  }, [onChanged]);


  const searchOwners = useCallback(async query => {

    try {
      const response = await invoke('manageMitigationPlan', { operation: 'search-owners', query });
      return response?.success ? response.users || [] : [];
    } catch {
      return [];
    }

  }, []);


  const openIssue = useCallback(issueKey => {

    router.open(`/browse/${encodeURIComponent(issueKey)}`).catch(() => {});

  }, []);


  return {
    busy,
    notice,
    clearNotice: () => setNotice(null),
    run,
    searchOwners,
    openIssue
  };

}
