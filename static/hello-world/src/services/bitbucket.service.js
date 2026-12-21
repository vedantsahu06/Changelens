/**
 * Frontend bridge wrappers for Bitbucket Code Intelligence.
 *
 * Only resolver names and non-sensitive metadata cross this layer. Tokens
 * are held by Forge's external-auth provider and never reach the browser.
 */

import { invoke } from '@forge/bridge';


function safeError(error, fallback) {
  // Resolver-side validation errors are explicitly marked safe; all raw
  // bridge/provider exceptions are replaced by a generic panel message.
  if (error?.safe === true && typeof error.message === 'string' && error.message.trim()) {
    return error;
  }
  const wrapped = new Error(fallback);
  wrapped.safe = true;
  return wrapped;
}

function validationError(message) {
  const error = new Error(message);
  error.safe = true;
  return error;
}


/**
 * Forge's external auth `requestCredentials()` intentionally interrupts the
 * resolver invocation by throwing a NeedsAuthenticationError named
 * `NEEDS_AUTHENTICATION_ERR` with `isExpectedError: true`. The platform uses
 * that control exception to launch the OAuth consent screen. It is not a
 * failure, so the panel must not display an authorization error for it.
 *
 * Only this exact platform control error is treated as an expected
 * interruption; real OAuth/provider failures continue to surface normally.
 */
export function isExpectedBitbucketAuthorizationInterruption(error) {
  if (!error) return false;

  const candidates = [
    error,
    error.cause,
    error.error,
    error.data
  ].filter(Boolean);

  for (const candidate of candidates) {
    const names = [
      candidate.name,
      candidate.code,
      candidate.type,
      candidate.errorCode
    ].filter(value => typeof value === 'string');

    if (names.includes('NEEDS_AUTHENTICATION_ERR')) return true;
    if (candidate.options?.isExpectedError === true || candidate.isExpectedError === true) {
      return true;
    }
  }

  // Some bridge serializations flatten Forge platform errors into a string
  // message. Match only the explicit platform error identifier.
  const flattened = [error.message, error.stack]
    .filter(value => typeof value === 'string')
    .join(' ');
  return /\bNEEDS_AUTHENTICATION_ERR\b/.test(flattened);
}


export async function getBitbucketConnection() {
  try {
    return await invoke('getBitbucketConnection');
  } catch (error) {
    throw safeError(error, 'Unable to check the Bitbucket connection.');
  }
}


export async function authorizeBitbucket() {
  try {
    return await invoke('authorizeBitbucket');
  } catch (error) {
    if (isExpectedBitbucketAuthorizationInterruption(error)) {
      // The OAuth consent flow was started by Forge. Return a neutral
      // pending state instead of an error; the hook reloads real status from
      // Forge after the flow/refresh.
      return {
        success: true,
        provider: 'bitbucket',
        connected: false,
        pendingAuthorization: true,
        reason: 'AUTHORIZATION_PENDING'
      };
    }
    throw safeError(error, 'Unable to start Bitbucket authorization.');
  }
}


export async function disconnectBitbucket() {
  try {
    return await invoke('disconnectBitbucket');
  } catch (error) {
    throw safeError(error, 'Unable to disconnect Bitbucket.');
  }
}


export async function getRepositoryAssociations() {
  try {
    const result = await invoke('getRepositoryAssociations');
    return Array.isArray(result?.associations) ? result.associations : [];
  } catch (error) {
    throw safeError(error, 'Unable to load repository associations.');
  }
}


export async function saveRepositoryAssociation({ workspace, repositorySlug, selectedRef }) {
  try {
    const result = await invoke('saveRepositoryAssociation', {
      workspace,
      repositorySlug,
      selectedRef
    });
    if (!result?.success) {
      throw validationError(result?.error?.message || 'The repository association could not be saved.');
    }
    return result.association;
  } catch (error) {
    if (error?.safe) throw error;
    throw safeError(error, 'The repository association could not be saved.');
  }
}


export async function removeRepositoryAssociation({ workspace, repositorySlug }) {
  try {
    const result = await invoke('removeRepositoryAssociation', {
      workspace,
      repositorySlug
    });
    if (!result?.success) {
      throw validationError(result?.error?.message || 'The repository association could not be removed.');
    }
    return result;
  } catch (error) {
    if (error?.safe) throw error;
    throw safeError(error, 'The repository association could not be removed.');
  }
}


export async function getCodeIntelligence() {
  try {
    return await invoke('getCodeIntelligence');
  } catch (error) {
    throw safeError(error, 'Code intelligence context could not be loaded.');
  }
}
