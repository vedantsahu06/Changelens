/**
 * Resolver surface for Bitbucket Code Intelligence.
 *
 * All identity comes from the Forge invocation context (never from panel
 * payload). Tokens never cross this boundary: only connection state and
 * redacted code-context metadata are returned.
 */

import {
  normalizeUserRepositoryAssociation
} from '../modules/code-intelligence/services/repository-resolution.service.js';
import {
  resolveResolverIdentity
} from '../modules/code-intelligence/utils/identity.js';
import {
  hasCodeEvidence,
  sanitizeSnapshotForCodeAccess
} from '../modules/code-intelligence/utils/snapshot-sanitizer.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;


function trustedIdentity(request) {
  const accountId = request?.context?.accountId;
  const cloudId = request?.context?.cloudId;

  if (
    typeof accountId !== 'string' ||
    !accountId.trim() ||
    typeof cloudId !== 'string' ||
    !cloudId.trim()
  ) {
    const error = new Error('Authenticated account and cloud context are required.');
    error.code = 'AUTHORIZATION_REQUIRED';
    throw error;
  }

  return {
    ...resolveResolverIdentity(request),
    accountId: accountId.trim(),
    cloudId: cloudId.trim()
  };
}


function trustedIssueKey(request) {
  const issueKey = request?.context?.extension?.issue?.key;
  if (typeof issueKey === 'string' && ISSUE_KEY_PATTERN.test(issueKey)) {
    return issueKey;
  }

  const payloadKey = typeof request?.payload?.issueKey === 'string'
    ? request.payload.issueKey.trim().toUpperCase()
    : null;

  if (payloadKey && ISSUE_KEY_PATTERN.test(payloadKey)) {
    return payloadKey;
  }

  const error = new Error('Jira issue context unavailable.');
  error.code = 'INVALID_ISSUE_KEY';
  throw error;
}


export function createCodeIntelligenceHandlers({
  authService,
  associationRepository,
  snapshotRepository,
  logger = console
}) {

  function safeFailure(error, fallbackMessage) {
    logger.warn?.(
      '[ChangeLens Code Intelligence] Request failed.',
      error?.code || error?.name || 'Error'
    );
    return {
      success: false,
      error: {
        code: error?.code || 'CODE_INTELLIGENCE_REQUEST_FAILED',
        message: fallbackMessage
      }
    };
  }

  async function checkAuthorization(identity) {
    if (!authService) {
      return { allowed: false, reasonCode: 'AUTHORIZATION_UNAVAILABLE' };
    }
    try {
      const status = await authService.getConnectionStatus(identity);
      if (!status?.connected) {
        return {
          allowed: false,
          reasonCode: status?.reason || 'AUTHORIZATION_REQUIRED'
        };
      }
      return { allowed: true, reasonCode: null };
    } catch {
      return { allowed: false, reasonCode: 'AUTHORIZATION_CHECK_FAILED' };
    }
  }

  return {

    async getBitbucketConnection(request) {
      const identity = trustedIdentity(request);
      if (!authService) {
        return {
          success: true,
          provider: 'bitbucket',
          connected: false,
          reason: 'AUTHORIZATION_UNAVAILABLE',
          accountId: identity.accountId,
          cloudId: identity.cloudId,
          account: null
        };
      }
      const status = await authService.getConnectionStatus(identity);
      return { success: true, ...status };
    },

    async authorizeBitbucket(request) {
      const identity = trustedIdentity(request);
      if (!authService) {
        return {
          success: false,
          error: {
            code: 'AUTHORIZATION_UNAVAILABLE',
            message: 'Bitbucket authorization is not configured for this app.'
          }
        };
      }
      // Forge's requestCredentials throws NeedsAuthenticationError to start
      // the consent flow. Let that platform control exception propagate.
      return authService.authorize(identity);
    },

    async disconnectBitbucket(request) {
      const identity = trustedIdentity(request);
      if (!authService) {
        return {
          success: true,
          provider: 'bitbucket',
          disconnected: true,
          providerCredentialRemoved: false,
          localAccessDisabled: true,
          message: 'Bitbucket access is disabled in ChangeLens.'
        };
      }
      return authService.disconnect(identity);
    },

    async getRepositoryAssociations(request) {
      const identity = trustedIdentity(request);
      const issueKey = trustedIssueKey(request);
      if (!associationRepository) {
        return { success: true, issueKey, associations: [] };
      }
      const associations = await associationRepository.list(issueKey, identity);
      return { success: true, issueKey, associations };
    },

    async saveRepositoryAssociation(request) {
      const identity = trustedIdentity(request);
      const issueKey = trustedIssueKey(request);

      if (!associationRepository) {
        return {
          success: false,
          error: {
            code: 'ASSOCIATION_STORAGE_UNAVAILABLE',
            message: 'Repository associations cannot be stored.'
          }
        };
      }

      const normalized = normalizeUserRepositoryAssociation({
        issueKey,
        workspace: request?.payload?.workspace,
        repositorySlug: request?.payload?.repositorySlug || request?.payload?.repository,
        repositoryUuid: request?.payload?.repositoryUuid,
        selectedRef: request?.payload?.selectedRef
      });

      if (!normalized) {
        return {
          success: false,
          error: {
            code: 'INVALID_REPOSITORY_ASSOCIATION',
            message: 'Provide a valid Bitbucket workspace, repository slug and branch or commit reference.'
          }
        };
      }

      try {
        const association = await associationRepository.save(
          issueKey,
          normalized,
          identity
        );
        return { success: true, issueKey, association };
      } catch (error) {
        return safeFailure(error, 'The repository association could not be saved.');
      }
    },

    async removeRepositoryAssociation(request) {
      const identity = trustedIdentity(request);
      const issueKey = trustedIssueKey(request);
      if (!associationRepository) {
        return { success: true, removed: false };
      }

      try {
        const result = await associationRepository.remove(issueKey, {
          workspace: request?.payload?.workspace,
          repositorySlug: request?.payload?.repositorySlug || request?.payload?.repository
        }, identity);
        return { success: true, issueKey, ...result };
      } catch (error) {
        return safeFailure(error, 'The repository association could not be removed.');
      }
    },

    async getCodeIntelligence(request) {
      const identity = trustedIdentity(request);
      const issueKey = trustedIssueKey(request);

      if (!snapshotRepository) {
        return {
          success: true,
          issueKey,
          codeContext: null,
          source: {
            status: 'not_integrated',
            provider: 'bitbucket',
            reasonCode: 'SNAPSHOT_UNAVAILABLE'
          }
        };
      }

      try {
        const stored = await snapshotRepository.getLatest(identity.accountId, issueKey);
        if (!stored?.snapshot) {
          return {
            success: true,
            issueKey,
            codeContext: null,
            source: {
              status: 'not_integrated',
              provider: 'bitbucket',
              reasonCode: 'NO_CONTEXT_SNAPSHOT'
            }
          };
        }

        let snapshot = stored.snapshot;
        if (hasCodeEvidence(snapshot)) {
          const access = await checkAuthorization(identity);
          snapshot = sanitizeSnapshotForCodeAccess(snapshot, {
            allowed: access.allowed,
            reasonCode: access.reasonCode
          });
        }
        return {
          success: true,
          issueKey,
          snapshotId: stored.snapshotId,
          codeContext: snapshot.context?.codeContext || null,
          source: snapshot.sources?.bitbucket || {
            status: 'not_integrated',
            provider: 'bitbucket'
          }
        };
      } catch (error) {
        return safeFailure(error, 'Code intelligence context could not be loaded.');
      }
    },

    async checkCodeAuthorization(request) {
      const identity = trustedIdentity(request);
      const access = await checkAuthorization(identity);
      return { success: true, ...access };
    }

  };
}


export function registerCodeIntelligenceResolvers(resolver, dependencies) {
  const handlers = createCodeIntelligenceHandlers(dependencies);
  for (const [name, handler] of Object.entries(handlers)) {
    resolver.define(name, handler);
  }
  return handlers;
}
