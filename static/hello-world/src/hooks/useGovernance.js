import {
  useState,
  useEffect,
  useRef,
  useCallback
} from 'react';

import { invoke } from '@forge/bridge';


/**
 * M3 — Change Governance state for the current issue.
 *
 * Governance state is stored per issue on the backend and shared by the
 * team, so it is loaded once when the view opens and reloaded after every
 * change. The issue is never sent from here: the backend takes it from the
 * panel's Forge context.
 *
 * States:
 *   loading – first load in progress
 *   ready   – overview available (it may be "not evaluated yet")
 *   error   – the overview could not be loaded
 *
 * `busy` names the operation in progress, so the UI can disable controls
 * and avoid duplicate submissions.
 */
export function useGovernance({ enabled = true, onChanged = null } = {}) {

  const [state, setState] = useState({
    status: 'loading',
    overview: null,
    error: null
  });

  const [busy, setBusy] = useState(null);

  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);


  const applyOverview = useCallback(response => {

    if (!mounted.current) return;

    if (!response?.success) {
      setState(current => ({
        status: current.overview ? 'ready' : 'error',
        overview: current.overview,
        error: response?.error?.message || 'Governance is unavailable.'
      }));
      return;
    }

    setState({ status: 'ready', overview: response, error: null });

  }, []);


  const reload = useCallback(async () => {

    try {
      applyOverview(await invoke('getGovernanceOverview'));
    } catch {
      applyOverview(null);
    }

  }, [applyOverview]);


  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);


  /**
   * Runs the policy engine (first evaluation or refresh). Existing
   * evidence, owners, waivers and tasks are kept by the backend.
   */
  const evaluate = useCallback(async snapshotId => {

    setBusy('evaluate');

    try {
      const response = await invoke(
        state.overview?.evaluated ? 'refreshGovernance' : 'evaluateGovernance',
        snapshotId ? { snapshotId } : {}
      );

      applyOverview(response);
      if (response?.success) {
        Promise.resolve(onChanged?.()).catch(() => {});
      }

      return response;
    } catch {
      applyOverview(null);
      return { success: false, error: { message: 'Governance evaluation failed.' } };
    } finally {
      if (mounted.current) setBusy(null);
    }

  }, [applyOverview, onChanged, state.overview?.evaluated]);


  /** Loads one obligation's details. */
  const loadObligation = useCallback(async obligationId => {

    try {
      return await invoke('getGovernanceObligation', { obligationId });
    } catch {
      return { success: false, error: { message: 'The obligation could not be loaded.' } };
    }

  }, []);


  /**
   * Runs a governance action (assign, status, evidence, verify,
   * acknowledge, waive, task) and reloads the overview on success.
   */
  const runAction = useCallback(async (operation, payload) => {

    setBusy(operation);

    try {
      const response = await invoke(operation, payload);

      if (response?.success) {
        await reload();
        Promise.resolve(onChanged?.()).catch(() => {});
      }

      return response;
    } catch {
      return { success: false, error: { message: 'The action could not be completed.' } };
    } finally {
      if (mounted.current) setBusy(null);
    }

  }, [onChanged, reload]);


  return {
    ...state,
    busy,
    reload,
    evaluate,
    loadObligation,
    runAction
  };

}
