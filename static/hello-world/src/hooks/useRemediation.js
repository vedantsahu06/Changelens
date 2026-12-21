import {
  useState,
  useEffect,
  useRef,
  useCallback
} from 'react';

import { invoke } from '@forge/bridge';


/**
 * Loads the M4 — Remediation Intelligence result for the current context
 * snapshot.
 *
 * The backend plans remediation from the snapshot M0 persisted, using the
 * M1 Blast Radius and M2 Incident Memory results (and M3 once available).
 * Results are cached per snapshot ID, so switching tabs never triggers a
 * new request; only a new snapshot (for example after a refresh) does.
 *
 * States:
 *   idle        – no persisted snapshot yet
 *   loading     – analysis in progress
 *   ready       – result available
 *   unavailable – the backend could not plan remediation
 */
export function useRemediation(snapshotId) {

  const [state, setState] = useState({
    status: 'idle',
    result: null,
    error: null
  });

  const cache = useRef(new Map());

  const latestRequest = useRef(null);


  const load = useCallback(async id => {

    latestRequest.current = id || null;

    if (!id) {

      setState({ status: 'idle', result: null, error: null });

      return;

    }


    if (cache.current.has(id)) {

      setState({ status: 'ready', result: cache.current.get(id), error: null });

      return;

    }


    setState(current => ({ ...current, status: 'loading', error: null }));


    try {

      const response = await invoke('analyzeRemediation', { snapshotId: id });

      // Ignore responses for snapshots that are no longer current.
      if (latestRequest.current !== id) return;

      if (!response?.success || response.result?.module !== 'M4') {

        setState({
          status: 'unavailable',
          result: null,
          error: response?.error?.message || 'Remediation planning is unavailable.'
        });

        return;

      }

      cache.current.set(id, response.result);

      setState({ status: 'ready', result: response.result, error: null });

    } catch {

      if (latestRequest.current !== id) return;

      setState({
        status: 'unavailable',
        result: null,
        error: 'Remediation planning is unavailable.'
      });

    }

  }, []);


  useEffect(() => {

    load(snapshotId);

  }, [snapshotId, load]);


  return state;

}
