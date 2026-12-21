import {
  useState,
  useEffect,
  useCallback,
  useRef
} from 'react';

import {
  getBitbucketConnection,
  authorizeBitbucket,
  disconnectBitbucket,
  getRepositoryAssociations,
  saveRepositoryAssociation,
  removeRepositoryAssociation
} from '../services/bitbucket.service';


const INITIAL_CONNECTION = {
  provider: 'bitbucket',
  connected: false,
  reason: null,
  account: null
};


/**
 * Manage the user's Bitbucket Code Intelligence connection and repository
 * associations. No tokens are stored or displayed in the browser.
 */
export function useBitbucketConnection({ enabled = true } = {}) {

  const [connection, setConnection] = useState(INITIAL_CONNECTION);
  const [associations, setAssociations] = useState([]);
  const [loading, setLoading] = useState(Boolean(enabled));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const [status, list] = await Promise.all([
        getBitbucketConnection(),
        getRepositoryAssociations()
      ]);

      if (!mounted.current) return;

      setConnection(status?.success === false ? INITIAL_CONNECTION : status || INITIAL_CONNECTION);
      setAssociations(list);
    } catch (err) {
      if (!mounted.current) return;
      setError('Unable to load Bitbucket connection status.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    reload();
  }, [reload]);

  const connect = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await authorizeBitbucket();
      if (!mounted.current) return result;
      if (result?.pendingAuthorization === true) {
        // Forge launched the external OAuth consent flow. Do not show an
        // error and do not trust a stale local flag: reload the authoritative
        // provider status when the hook can.
        await reload();
        return result;
      }
      if (result?.success === false) {
        setError(result?.error?.message || 'Unable to connect Bitbucket.');
        return result;
      }
      setConnection(result || INITIAL_CONNECTION);
      await reload();
      return result;
    } catch (err) {
      if (mounted.current) setError('Unable to start Bitbucket authorization.');
      return null;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [reload]);

  const disconnect = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await disconnectBitbucket();
      if (!mounted.current) return result;
      await reload();
      return result;
    } catch (err) {
      if (mounted.current) setError('Unable to disconnect Bitbucket.');
      return null;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [reload]);

  const addAssociation = useCallback(async input => {
    setBusy(true);
    setError(null);
    try {
      await saveRepositoryAssociation(input);
      if (!mounted.current) return null;
      await reload();
      return true;
    } catch (err) {
      if (mounted.current) {
        setError(err?.safe === true && err.message
          ? err.message
          : 'The repository association could not be saved.');
      }
      return null;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [reload]);

  const removeAssociation = useCallback(async input => {
    setBusy(true);
    setError(null);
    try {
      await removeRepositoryAssociation(input);
      if (!mounted.current) return null;
      await reload();
      return true;
    } catch (err) {
      if (mounted.current) {
        setError(err?.safe === true && err.message
          ? err.message
          : 'The repository association could not be removed.');
      }
      return null;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [reload]);

  return {
    connection,
    associations,
    loading,
    busy,
    error,
    connected: connection?.connected === true,
    connect,
    disconnect,
    addAssociation,
    removeAssociation,
    reload
  };
}
