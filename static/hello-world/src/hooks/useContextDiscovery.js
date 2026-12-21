import {
  useState,
  useCallback,
  useRef
} from 'react';

import { invoke } from '@forge/bridge';

export function useContextDiscovery() {

  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const requestInProgress = useRef(false);

  const discoverContext = useCallback(async ({ preferCache = false } = {}) => {

    if (requestInProgress.current) {
      return;
    }

    requestInProgress.current = true;

    setLoading(true);
    setError(null);

    try {

      // Opening the issue panel should not repeat the full engineering
      // discovery when a fresh persisted snapshot exists. Explicit refresh
      // skips this fast path and always discovers new context.
      if (preferCache) {
        try {
          const cached = await invoke('getLatestContext');
          if (cached?.context?.jira && cached?.persistence?.status === 'persisted') {
            setSnapshot(cached);
            return cached;
          }
        } catch {
          // Older deployments or a cache read failure fall through to
          // normal discovery below.
        }
      }

      const result = await invoke('discoverContext');

      if (!result?.context?.jira) {
        throw new Error(
          'Invalid engineering context received.'
        );
      }

      setSnapshot(result);

      return result;

    } catch (err) {

      setError(
        err.message || 'Context discovery failed.'
      );

      return null;

    } finally {

      requestInProgress.current = false;
      setLoading(false);

    }

  }, []);

  return {
    snapshot,
    loading,
    error,
    discoverContext,

    hasContext: Boolean(snapshot?.context?.jira),

    refreshing: loading && Boolean(snapshot),

    stale: Boolean(snapshot && error)
  };
}