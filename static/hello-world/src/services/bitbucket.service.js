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
