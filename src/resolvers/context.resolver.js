import {
  contextDiscoveryService
} from '../modules/context-discovery';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import { kvs } from '@forge/kvs';

// const snapshotRepository =
//   new SnapshotRepository();

const snapshotRepository =
  new SnapshotRepository({
    storage: kvs
  });

export function registerContextResolvers(resolver) {

  resolver.define('discoverContext', async request => {

    const issueKey =
      request.context?.extension?.issue?.key;

    const cloudId =
      request.context?.cloudId;

    const accountId =
      request.context?.accountId;

    if (!issueKey) {
      throw new Error(
        'Jira issue context unavailable.'
      );
    }

    // Discover engineering context.

    const snapshot =
      await contextDiscoveryService.discover(
        issueKey,
        cloudId
      );

    // Persist the context snapshot.

    try {

      if (!accountId) {
        throw new Error(
          'Authenticated account context unavailable.'
        );
      }

      if (snapshot.validation?.status === 'invalid') {

  throw new Error(
    'Snapshot failed context integrity validation'
  );
}

      const persistence =
        await snapshotRepository.save(
          snapshot,
          accountId
        );

      snapshot.persistence = persistence;

    } catch (error) {

      snapshot.persistence = {
        status: 'failed',
        error: error.message
      };

      snapshot.warnings.push({
        source: 'snapshotPersistence',
        code: 'SNAPSHOT_STORAGE_FAILED',
        message: error.message
      });

    }

    return snapshot;

  });

}