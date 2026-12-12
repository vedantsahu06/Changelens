import {
  useState,
  useEffect,
  useRef,
  useCallback
} from 'react';

import { invoke } from '@forge/bridge';


const IDLE = { status: 'idle', result: null, error: null };

const LOADING = { status: 'loading', result: null, error: null };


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
 * Each part has the states:
 *   idle        – no persisted snapshot yet
 *   loading     – analysis in progress
 *   ready       – result available
 *   unavailable – the backend could not produce the result
 */
export function useReleaseAnalysis(snapshotId) {

  const [state, setState] = useState({
    remediation: IDLE,
    releaseConfidence: IDLE
  });

  const cache = useRef(new Map());

  const latestRequest = useRef(null);


  const load = useCallback(async id => {

    latestRequest.current = id || null;

    if (!id) {
      setState({ remediation: IDLE, releaseConfidence: IDLE });
      return;
    }

    if (cache.current.has(id)) {
      setState(cache.current.get(id));
      return;
    }

    setState({ remediation: LOADING, releaseConfidence: LOADING });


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

      next = { remediation, releaseConfidence };

      // Only complete answers are cached; a failure is retried next time.
      if (remediation.status === 'ready' && releaseConfidence.status === 'ready') {
        cache.current.set(id, next);
      }

    } catch {

      if (latestRequest.current !== id) return;

      next = {
        remediation: { status: 'unavailable', result: null, error: 'Remediation planning is unavailable.' },
        releaseConfidence: { status: 'unavailable', result: null, error: 'Release readiness is unavailable.' }
      };

    }

    setState(next);

  }, []);


  useEffect(() => {

    load(snapshotId);

  }, [snapshotId, load]);


  return state;

}
