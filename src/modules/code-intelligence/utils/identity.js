/**
 * Trusted identity helpers shared by the Jira resolver and Rovo actions.
 *
 * Forge function/resolver contexts place the installation id under
 * `context.installation.ari.installationId` (and older/test contexts may
 * provide it directly). Both execution paths must derive the identity the
 * same way so provider status and local disconnect markers agree.
 */

export function installationIdFromContext(context) {

  if (!context || typeof context !== 'object') return null;

  return (
    context.installation?.ari?.installationId ||
    context.installationId ||
    context.installation?.installationId ||
    null
  );

}


export function resolveResolverIdentity(request) {

  return {
    accountId: request?.context?.accountId || null,
    cloudId: request?.context?.cloudId || null,
    installationId: installationIdFromContext(request?.context)
  };

}


/**
 * Trusted context object passed from Rovo actions into module request
 * handlers. It carries the full account/cloud/installation identity so
 * downstream Bitbucket access revalidation uses the same scope as the panel
 * instead of a synthetic context missing cloudId/installationId.
 */
export function handlerContextForRovo({
  authorization = null,
  payload = null,
  context = null,
  issueKey = null
} = {}) {
  const identity = resolveRovoIdentity({ authorization, payload, context });
  return {
    accountId: authorization?.accountId || identity.accountId,
    cloudId: identity.cloudId,
    installationId: identity.installationId,
    extension: {
      issue: {
        key: authorization?.issueKey || issueKey || null
      }
    }
  };
}


export function resolveRovoIdentity({
  authorization = null,
  payload = null,
  context = null
} = {}) {

  const installedCloudIds = Array.isArray(context?.installation?.contexts)
    ? context.installation.contexts.map(item => item?.cloudId).filter(Boolean)
    : [];

  const cloudId =
    payload?.context?.cloudId ||
    context?.cloudId ||
    (installedCloudIds.length === 1 ? installedCloudIds[0] : null);

  const accountId =
    authorization?.accountId ||
    context?.principal?.accountId ||
    context?.accountId ||
    null;

  return {
    accountId,
    cloudId,
    installationId: installationIdFromContext(context)
  };

}
