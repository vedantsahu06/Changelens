/**
 * User-scoped Bitbucket authentication through Forge external OAuth 2.0.
 *
 * The Forge external provider stores and refreshes the user's OAuth tokens
 * and injects the bearer token into requests made with `withProvider`.
 * This service never receives, stores, logs or returns access/refresh
 * tokens. It keeps only a small local suppression marker so the app's
 * Disconnect action stops using cached/connected credentials until the user
 * explicitly reconnects. Full credential revocation remains managed by the
 * user's Atlassian connected-apps page.
 */

import api from '@forge/api';
import { createHash } from 'node:crypto';

import { BitbucketClient } from '../clients/bitbucket.client.js';


export const BITBUCKET_PROVIDER_KEY = 'bitbucket';
export const BITBUCKET_REMOTE_KEY = 'bitbucket-rest';


export class BitbucketAuthError extends Error {
  constructor(code, message, { status = null, reasonCode = code } = {}) {
    super(message);
    this.name = 'BitbucketAuthError';
    this.code = code;
    this.status = status;
    this.reasonCode = reasonCode;
  }
}


function defaultProviderFactory() {
  return api.asUser().withProvider(BITBUCKET_PROVIDER_KEY, BITBUCKET_REMOTE_KEY);
}


function normalizeIdentity(identity) {
  const accountId = typeof identity?.accountId === 'string' ? identity.accountId.trim() : '';
  const cloudId = typeof identity?.cloudId === 'string' ? identity.cloudId.trim() : '';

  if (!accountId || !cloudId) {
    throw new BitbucketAuthError(
      'AUTHENTICATION_REQUIRED',
      'A trusted authenticated user and cloud context are required.',
      { status: 401 }
    );
  }

  return {
    accountId,
    cloudId,
    installationId: identity?.installationId ? String(identity.installationId) : null
  };
}


function connectionKey(identity, installationId = identity.installationId) {
  const digest = createHash('sha256')
    .update(JSON.stringify([
      identity.accountId,
      identity.cloudId,
      installationId || 'default'
    ]))
    .digest('hex');
  return `code-intelligence:bitbucket:connection:${digest}`;
}


export class BitbucketAuthService {

  constructor({
    providerFactory = defaultProviderFactory,
    storage = null,
    now = () => Date.now()
  } = {}) {
    this.providerFactory = providerFactory;
    this.storage = storage;
    this.now = now;
  }


  requireIdentity(identity) {
    return normalizeIdentity(identity);
  }


  async getProvider(identity) {
    const safeIdentity = normalizeIdentity(identity);
    try {
      const provider = this.providerFactory(safeIdentity);
      if (!provider || typeof provider.hasCredentials !== 'function') {
        throw new BitbucketAuthError('AUTHORIZATION_UNAVAILABLE', 'Bitbucket authorization is not configured for this app.');
      }
      return { provider, identity: safeIdentity };
    } catch (error) {
      if (error instanceof BitbucketAuthError) throw error;
      throw new BitbucketAuthError(
        'AUTHORIZATION_UNAVAILABLE',
        'Bitbucket authorization is unavailable.',
        { status: 503 }
      );
    }
  }


  async isLocallyDisconnected(identity) {
    if (!this.storage?.get) return false;
    try {
      const current = await this.storage.get(connectionKey(identity));
      if (current?.disconnectedAt) return true;
      // Earlier builds did not read installation.ari.installationId and
      // stored the marker with the fallback 'default' segment.
      if (identity.installationId) {
        const legacy = await this.storage.get(connectionKey(identity, null));
        return Boolean(legacy?.disconnectedAt);
      }
      return false;
    } catch {
      return false;
    }
  }


  async rememberDisconnected(identity) {
    if (!this.storage?.set) return false;
    await this.storage.set(connectionKey(identity), {
      disconnectedAt: new Date(this.now()).toISOString()
    });
    return true;
  }


  async clearDisconnected(identity) {
    if (!this.storage?.delete) return;
    try {
      await this.storage.delete(connectionKey(identity));
      if (identity.installationId) {
        await this.storage.delete(connectionKey(identity, null));
      }
    } catch {
      // Best effort; a successful authorization check still allows access.
    }
  }


  async getConnectionStatus(identity) {

    const safeIdentity = normalizeIdentity(identity);

    if (await this.isLocallyDisconnected(safeIdentity)) {
      return {
        provider: 'bitbucket',
        connected: false,
        reason: 'DISCONNECTED',
        accountId: safeIdentity.accountId,
        cloudId: safeIdentity.cloudId
      };
    }

    try {
      const { provider } = await this.getProvider(safeIdentity);
      const connected = Boolean(await provider.hasCredentials());
      let account = null;

      if (connected && typeof provider.getAccount === 'function') {
        try {
          const profile = await provider.getAccount();
          account = profile
            ? { id: profile.id || null, displayName: profile.displayName || null }
            : null;
        } catch {
          account = null;
        }
      }

      return {
        provider: 'bitbucket',
        connected,
        reason: connected ? null : 'AUTHORIZATION_REQUIRED',
        accountId: safeIdentity.accountId,
        cloudId: safeIdentity.cloudId,
        account
      };
    } catch (error) {
      return {
        provider: 'bitbucket',
        connected: false,
        reason: error?.code || 'CONNECTION_CHECK_FAILED',
        accountId: safeIdentity.accountId,
        cloudId: safeIdentity.cloudId
      };
    }
  }


  async authorize(identity) {

    const safeIdentity = normalizeIdentity(identity);
    const { provider } = await this.getProvider(safeIdentity);

    // Reconnecting after ChangeLens disconnect must work even though Forge
    // still holds the provider credential (the runtime has no delete API).
    // Check the real provider state before requesting consent again.
    let alreadyConnected = false;
    try {
      alreadyConnected = Boolean(await provider.hasCredentials());
    } catch {
      alreadyConnected = false;
    }

    if (alreadyConnected) {
      await this.clearDisconnected(safeIdentity);
      return this.getConnectionStatus(safeIdentity);
    }

    if (await this.isLocallyDisconnected(safeIdentity)) {
      await this.clearDisconnected(safeIdentity);
    }

    // requestCredentials throws Forge's NeedsAuthenticationError, which the
    // platform intercepts to run the OAuth consent flow and stops this
    // invocation. It must propagate to Forge (and be handled as expected in
    // the panel) instead of being swallowed as a generic failure.
    if (typeof provider.requestCredentials === 'function') {
      const outcome = await provider.requestCredentials();
      if (outcome === false) {
        return {
          provider: 'bitbucket',
          connected: false,
          pendingAuthorization: true,
          reason: 'AUTHORIZATION_PENDING'
        };
      }
    }

    try {
      const connected = Boolean(await provider.hasCredentials());
      if (!connected) {
        return {
          provider: 'bitbucket',
          connected: false,
          pendingAuthorization: true,
          reason: 'AUTHORIZATION_REQUIRED'
        };
      }
      return this.getConnectionStatus(safeIdentity);
    } catch (error) {
      return {
        provider: 'bitbucket',
        connected: false,
        reason: error?.code || 'AUTHORIZATION_FAILED'
      };
    }
  }


  async disconnect(identity) {

    const safeIdentity = normalizeIdentity(identity);
    const { provider } = await this.getProvider(safeIdentity);

    let providerDisconnected = false;

    // Forge external auth does not expose token deletion in the runtime API,
    // but if a future/test provider implements it we use it. Otherwise we
    // suppress ChangeLens access locally and tell the user how to revoke
    // the provider grant in Atlassian connected apps.
    for (const method of ['disconnect', 'revokeCredentials', 'deleteCredentials']) {
      if (typeof provider[method] === 'function') {
        try {
          await provider[method]();
          providerDisconnected = true;
          break;
        } catch {
          // Fall back to local suppression below.
        }
      }
    }

    await this.rememberDisconnected(safeIdentity);

    return {
      provider: 'bitbucket',
      disconnected: true,
      providerCredentialRemoved: providerDisconnected,
      localAccessDisabled: true,
      message: providerDisconnected
        ? 'Bitbucket access has been disconnected.'
        : 'ChangeLens Bitbucket access is disabled. Remove the app grant from your Atlassian connected apps to revoke the provider credential completely.'
    };
  }


  async requireAuthorization(identity, repository = null, { checkRepository = null } = {}) {

    const safeIdentity = normalizeIdentity(identity);

    if (await this.isLocallyDisconnected(safeIdentity)) {
      throw new BitbucketAuthError(
        'AUTHORIZATION_REQUIRED',
        'Bitbucket is disconnected. Reconnect it to inspect repository code.',
        { status: 401, reasonCode: 'DISCONNECTED' }
      );
    }

    const { provider } = await this.getProvider(safeIdentity);
    let connected = false;

    try {
      connected = Boolean(await provider.hasCredentials());
    } catch {
      throw new BitbucketAuthError(
        'AUTHORIZATION_CHECK_FAILED',
        'Bitbucket authorization could not be checked.',
        { status: 503 }
      );
    }

    if (!connected) {
      throw new BitbucketAuthError(
        'AUTHORIZATION_REQUIRED',
        'Connect Bitbucket to inspect repository code.',
        { status: 401, reasonCode: 'AUTHORIZATION_REQUIRED' }
      );
    }

    if (repository && typeof checkRepository === 'function') {
      const allowed = await checkRepository(repository, safeIdentity);
      if (!allowed) {
        throw new BitbucketAuthError(
          'REPOSITORY_ACCESS_DENIED',
          'You do not have access to this Bitbucket repository.',
          { status: 403, reasonCode: 'REPOSITORY_ACCESS_DENIED' }
        );
      }
    }

    return { identity: safeIdentity, provider };
  }


  async getAuthorizedTransport(identity) {

    const { provider } = await this.requireAuthorization(identity);

    if (typeof provider.fetch !== 'function') {
      throw new BitbucketAuthError(
        'AUTHORIZATION_UNAVAILABLE',
        'Bitbucket provider transport is unavailable.'
      );
    }

    return async (path, init = {}) => {
      const method = String(init?.method || 'GET').toUpperCase();
      if (method !== 'GET') {
        throw new BitbucketAuthError(
          'READ_ONLY_VIOLATION',
          'Bitbucket integration is read-only.'
        );
      }
      return provider.fetch(path, { ...init, method: 'GET' });
    };
  }


  async getAuthorizedClient(identity, options = {}) {
    const safeIdentity = normalizeIdentity(identity);
    await this.requireAuthorization(safeIdentity);
    return new BitbucketClient({
      authService: this,
      identity: safeIdentity,
      ...options
    });
  }
}
