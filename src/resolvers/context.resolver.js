
import {
  contextDiscoveryService
} from '../modules/context-discovery';

export function registerContextResolvers(resolver) {
  resolver.define('discoverContext', async request => {
    const issueKey =
      request.context?.extension?.issue?.key;

    const cloudId = request.context?.cloudId;

    if (!issueKey) {
      throw new Error(
        'Jira issue context unavailable.'
      );
    }

    return await contextDiscoveryService.discover(
      issueKey,
      cloudId
    );
  });
}
