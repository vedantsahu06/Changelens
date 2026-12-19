import {
  useState,
  useEffect,
  useRef,
  useCallback
} from 'react';

import { invoke } from '@forge/bridge';


/**
 * Loads the M2 — Incident Memory result for the current context snapshot.
 *
 * The analysis runs on the backend against the snapshot that M0 already
 * persisted, so no context discovery is repeated. Results are cached per
 * snapshot ID, which means switching tabs never triggers a new request;
 * only a new snapshot (for example after a refresh) does.
 *
 * States:
 *   idle        – no persisted snapshot yet
 *   loading     – analysis in progress
 *   ready       – result available
 *   unavailable – the backend could not analyse the snapshot
 */
export function useIncidentMemory(snapshotId) {

  const [state, setState] = useState({
    status: 'idle',
    result: null,
    error: null
  });

  const cache = useRef(new Map());

  const latestRequest = useRef(null);


  const load = useCallback(async id => {

    // Mark the requested snapshot as current before any early return. A
    // cache hit must also cancel an older in-flight response, otherwise a
    // slow request for a previous snapshot would overwrite the cached one.
    latestRequest.current = id || null;

    if (!id) {

      setState({
        status: 'idle',
        result: null,
        error: null
      });

      return;

    }


    if (cache.current.has(id)) {

      setState({
        status: 'ready',
        result: cache.current.get(id),
        error: null
      });

      return;

    }


    setState(current => ({
      ...current,
      status: 'loading',
      error: null
    }));


    try {

      const response = await invoke(
        'analyzeIncidentMemory',
        { snapshotId: id }
      );

      // Ignore responses for snapshots that are no longer current.

      if (latestRequest.current !== id) {
        return;
      }

      if (!response?.success || response.result?.module !== 'M2') {

        setState({
          status: 'unavailable',
          result: null,
          error:
            response?.error?.message ||
            'Incident Memory analysis is unavailable.'
        });

        return;

      }

      cache.current.set(id, response.result);

      setState({
        status: 'ready',
        result: response.result,
        error: null
      });

    } catch {

      if (latestRequest.current !== id) {
        return;
      }

      setState({
        status: 'unavailable',
        result: null,
        error: 'Incident Memory analysis is unavailable.'
      });

    }

  }, []);


  useEffect(() => {

    load(snapshotId);

  }, [snapshotId, load]);


  return state;

}
