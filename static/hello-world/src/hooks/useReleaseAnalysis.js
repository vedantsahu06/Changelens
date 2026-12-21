import {
  useState,
  useEffect,
  useRef,
  useCallback
} from 'react';

import { invoke } from '@forge/bridge';


const IDLE = { status: 'idle', result: null, error: null };

const LOADING = { status: 'loading', result: null, error: null };

const NO_ACCESS = { canApprove: false, canCreate: false, canAssign: false, canLink: false, canVerify: false, checked: false };

const IDLE_STATE = {
  governance: IDLE,
  remediation: IDLE,
  releaseConfidence: IDLE,
  mitigation: { ...IDLE, access: NO_ACCESS },
  verification: IDLE,
  knowledge: IDLE
};

const LOADING_STATE = {
  governance: LOADING,
  remediation: LOADING,
  releaseConfidence: LOADING,
  mitigation: { ...LOADING, access: NO_ACCESS },
  verification: LOADING,
  knowledge: LOADING
};


/**
 * Loads M4 — Remediation Intelligence and M5 — Release Confidence for the
 * current context snapshot with ONE backend request.
 *
 * The analyzeReleaseConfidence resolver runs M1, M4 and M5 in a single
 * orchestrator run (M2 once, with its postmortem search) and returns the
 * M4 plan of that same run next to the M5 verdict. Using one request means
 * nothing is analysed twice and the plan and the verdict always describe
 * the same risks. If M5 fails, the plan is still shown.
 *
 * Results are cached per snapshot ID, so switching tabs never triggers a
 * new request; only a new snapshot (for example after a refresh) does.
 *
 * The same response carries S1 — Mitigation Management (the approved
 * plan's tracker, or nothing when no plan is approved) and the user's plan
 * permissions. `reload()` runs the analysis again for the same snapshot,
 * bypassing the cache; the panel calls it after every plan change, so the
 * plan, M4's coverage and M5's verdict are updated together.
 *
 * Each part has the states:
 *   idle        – no persisted snapshot yet
 *   loading     – analysis in progress
 *   ready       – result available
 *   unavailable – the backend could not produce the result
 */
export function useReleaseAnalysis(snapshotId) {

  const [state, setState] = useState(IDLE_STATE);

  const cache = useRef(new Map());

  const latestRequest = useRef(null);


  const load = useCallback(async (id, { force = false } = {}) => {

    latestRequest.current = id || null;

    if (!id) {
      setState(IDLE_STATE);
      return;
    }

    if (!force && cache.current.has(id)) {
      setState(cache.current.get(id));
      return;
    }

    // A forced reload keeps showing the current results while it runs.
    if (force) {
      setState(current => ({ ...current, reloading: true }));
    } else {
      setState(LOADING_STATE);
    }


    let next;

    try {

      const response = await invoke('analyzeReleaseConfidence', { snapshotId: id });

      // Ignore responses for snapshots that are no longer current.
      if (latestRequest.current !== id) return;

      const remediation = response?.remediation?.module === 'M4'
        ? { status: 'ready', result: response.remediation, error: null }
        : {
            status: 'unavailable',
            result: null,
            error: response?.error?.message || 'Remediation planning is unavailable.'
          };

      const releaseConfidence = response?.success && response.result?.module === 'M5'
        ? { status: 'ready', result: response.result, error: null }
        : {
            status: 'unavailable',
            result: null,
            error: response?.error?.message || 'Release readiness is unavailable.'
          };

      const mitigation = {
        status: remediation.status === 'ready' ? 'ready' : 'unavailable',
        result: response?.mitigation?.module === 'S1' ? response.mitigation : null,
        access: response?.mitigationAccess || NO_ACCESS,
        error: null
      };

      // S2 — verification of the plan's finished work (same run).
      const verification = {
        status: remediation.status === 'ready' ? 'ready' : 'unavailable',
        result: response?.verification?.module === 'S2' ? response.verification : null,
        error: null
      };

      // S3 — retained verified outcomes and lessons (same run).
      const knowledge = {
        status: remediation.status === 'ready' ? 'ready' : 'unavailable',
        result: response?.knowledge?.module === 'S3' ? response.knowledge : null,
        error: null
      };

      // M3 — governance result evaluated in the same run (for the graph).
      const governance = response?.governance?.module === 'M3'
        ? { status: 'ready', result: response.governance, error: null }
        : {
            status: 'unavailable',
            result: null,
            error: response?.error?.message || 'Governance is unavailable.'
          };

      next = { governance, remediation, releaseConfidence, mitigation, verification, knowledge };

      // Only complete answers are cached; a failure is retried next time.
      if (remediation.status === 'ready' && releaseConfidence.status === 'ready') {
        cache.current.set(id, next);
      }

    } catch {

      if (latestRequest.current !== id) return;

      // A failed refresh keeps the results already shown.
      if (force) {
        setState(current => ({ ...current, reloading: false }));
        return;
      }

      next = {
        governance: { status: 'unavailable', result: null, error: 'Governance is unavailable.' },
        remediation: { status: 'unavailable', result: null, error: 'Remediation planning is unavailable.' },
        releaseConfidence: { status: 'unavailable', result: null, error: 'Release readiness is unavailable.' },
        mitigation: { status: 'unavailable', result: null, access: NO_ACCESS, error: 'The mitigation plan is unavailable.' },
        verification: { status: 'unavailable', result: null, error: 'Verification is unavailable.' },
        knowledge: { status: 'unavailable', result: null, error: 'Knowledge retention is unavailable.' }
      };

    }

    setState(next);

  }, []);


  useEffect(() => {

    load(snapshotId);

  }, [snapshotId, load]);


  const reload = useCallback(() => load(snapshotId, { force: true }), [snapshotId, load]);


  return { ...state, reload };

}
