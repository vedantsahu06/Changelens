import {
  contextDiscoveryService
} from '../modules/context-discovery';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import { kvs } from '@forge/kvs';

import {
  runAnalysis,
  ANALYSIS_SCHEMA_VERSION
} from '../orchestrator/analysis.orchestrator';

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

    // Run the snapshot-only analytical modules (M1) against the snapshot.
    //
    // This happens AFTER persistence, so the stored snapshot remains the
    // immutable M0 context; the analysis is attached to the response
    // only. Module failures are isolated inside the orchestrator; this
    // guard covers unexpected orchestrator errors so context discovery
    // is still returned to the user.

    try {

      // M2 is not requested here: the panel loads it from the dedicated
      // analyzeIncidentMemory resolver, which also searches Confluence for
      // postmortems. Running it here too would analyse the snapshot twice.
      snapshot.analysis = runAnalysis(snapshot, { modules: ['M1'] });

    } catch (error) {

      snapshot.analysis = {
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        status: 'failed',
        error: error.message,
        modules: {}
      };

      snapshot.warnings.push({
        source: 'analysis',
        code: 'ANALYSIS_FAILED',
        message: error.message
      });

    }

    return snapshot;

  });

}