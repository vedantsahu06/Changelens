/**
 * Forge runtime instances for Bitbucket Code Intelligence.
 *
 * Credentials remain in Forge's external-auth provider. The service only
 * stores a local disconnect suppression marker in KVS and never persists
 * access/refresh tokens.
 */

import { kvs } from '@forge/kvs';

import { BitbucketAuthService } from './services/bitbucket-auth.service.js';
import { CodeContextService } from './services/code-context.service.js';
import { RepositoryAssociationRepository } from './repositories/repository-association.repository.js';
import {
  hasCodeEvidence,
  sanitizeSnapshotForCodeAccess,
  stripCodeIntelligenceFromSnapshot
} from './utils/snapshot-sanitizer.js';


export const bitbucketAuthService = new BitbucketAuthService({
  storage: kvs
});

export const repositoryAssociationRepository =
  new RepositoryAssociationRepository({ storage: kvs });

export const codeContextService = new CodeContextService({
  authService: bitbucketAuthService
});


/**
 * Re-checks the user's local Bitbucket authorization before stored code
 * evidence is returned. A false result is treated as revoked/disconnected.
 */
export async function checkBitbucketCodeAccess(identity, options = {}) {
  if (!identity?.accountId || !identity?.cloudId) {
    return {
      allowed: false,
      reasonCode: 'AUTHORIZATION_REQUIRED'
    };
  }

  try {
    const status = await bitbucketAuthService.getConnectionStatus(identity);
    if (!status?.connected) {
      // Known Forge limitation: external-auth credentials stored through a
      // Jira resolver are not always visible to a Rovo action invocation
      // (`hasCredentials()` returns false with AUTHORIZATION_REQUIRED).
      // For a recent snapshot already collected by the ChangeLens panel for
      // this same account + issue, allow reuse as long as the user has not
      // disconnected Bitbucket in ChangeLens. Explicit disconnect still fails
      // closed, and no new Bitbucket API access is granted here.
      const providerUnavailableInRovo = ['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_UNAVAILABLE']
        .includes(status?.reason);
      if (options?.allowRecentPanelSnapshot && providerUnavailableInRovo) {
        const locallyDisconnected = typeof bitbucketAuthService.isLocallyDisconnected === 'function'
          ? await bitbucketAuthService.isLocallyDisconnected(identity)
          : false;
        if (!locallyDisconnected) {
          return {
            allowed: true,
            reasonCode: null,
            basis: 'recent-panel-snapshot'
          };
        }
        return {
          allowed: false,
          reasonCode: 'DISCONNECTED'
        };
      }
      return {
        allowed: false,
        reasonCode: status?.reason || 'AUTHORIZATION_REQUIRED'
      };
    }
    return { allowed: true, reasonCode: null };
  } catch {
    return {
      allowed: false,
      reasonCode: 'AUTHORIZATION_CHECK_FAILED'
    };
  }
}


export async function sanitizeSnapshotForRequest(snapshot, identity) {
  if (!hasCodeEvidence(snapshot)) return snapshot;
  const access = await checkBitbucketCodeAccess(identity);
  return sanitizeSnapshotForCodeAccess(snapshot, {
    allowed: access.allowed,
    reasonCode: access.reasonCode
  });
}


export { hasCodeEvidence, sanitizeSnapshotForCodeAccess, stripCodeIntelligenceFromSnapshot };
