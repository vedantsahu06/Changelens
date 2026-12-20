/**
 * Request handling for the Jira issue panel's M0 context discovery.
 *
 * The issue and account always come from the Forge invocation context,
 * never from the payload. Discovery runs as the authenticated user, and
 * internal errors are logged rather than exposed to the panel.
 *
 * Dependencies are injected so this can be tested without Forge.
 */

import {
  runAnalysis,
  ANALYSIS_SCHEMA_VERSION
} from '../orchestrator/analysis.orchestrator.js';
import {
  resolveResolverIdentity
} from '../modules/code-intelligence/utils/identity.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;


export function createContextRequestHandler({
  contextDiscoveryService,
  snapshotRepository,
  repositoryAssociationRepository = null,
  analyze = runAnalysis,
  logger = console
}) {

  if (!contextDiscoveryService || !snapshotRepository) {
    throw new Error('Context request handling requires discovery and snapshot storage.');
  }

  return async function handleContextRequest(request) {

    const issueKey = request?.context?.extension?.issue?.key;

    const cloudId = request?.context?.cloudId;

    const accountId = request?.context?.accountId;


    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      throw new Error('Jira issue context unavailable.');
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('Authenticated account context unavailable.');
    }


    let snapshot;

    try {
      const identity = {
        ...resolveResolverIdentity(request),
        accountId,
        cloudId
      };

      let userAssociations = [];

      if (repositoryAssociationRepository?.list) {
        try {
          userAssociations = await repositoryAssociationRepository.list(issueKey, identity);
        } catch {
          userAssociations = [];
        }
      }

      snapshot = await contextDiscoveryService.discover(issueKey, cloudId, {
        identity,
        userAssociations
      });
    } catch (error) {
      logger.error?.(
        '[ChangeLens M0] Context discovery failed.',
        error?.name || 'Error'
      );

      throw new Error('Engineering context could not be collected for this issue.');
    }


    // Persist the context snapshot. A storage failure degrades the
    // response (snapshot not reusable by later actions) but never leaks
    // storage details to the panel.
    try {
      if (snapshot.validation?.status === 'invalid') {
        throw new Error('Snapshot failed context integrity validation');
      }

      const persistence = await snapshotRepository.save(snapshot, accountId);

      snapshot.persistence = persistence;
    } catch (error) {
      logger.warn?.(
        '[ChangeLens M0] Snapshot was not persisted.',
        error?.name || 'Error'
      );

      snapshot.persistence = {
        status: 'failed'
      };

      snapshot.warnings.push({
        source: 'snapshotPersistence',
        code: 'SNAPSHOT_STORAGE_FAILED',
        message: 'The context snapshot could not be stored.'
      });
    }


    // Run snapshot-only analytical modules (M1) after persistence, so the
    // stored snapshot stays immutable M0 context.
    try {
      snapshot.analysis = analyze(snapshot, { modules: ['M1'] });
    } catch (error) {
      logger.error?.(
        '[ChangeLens M0] Analysis failed.',
        error?.name || 'Error'
      );

      snapshot.analysis = {
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        status: 'failed',
        modules: {}
      };

      snapshot.warnings.push({
        source: 'analysis',
        code: 'ANALYSIS_FAILED',
        message: 'The ChangeLens analysis could not be completed.'
      });
    }


    return snapshot;

  };

}
