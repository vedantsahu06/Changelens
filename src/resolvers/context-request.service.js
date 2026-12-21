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
import {
  sanitizeSnapshotForCodeAccess
} from '../modules/code-intelligence/utils/snapshot-sanitizer.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

export const PANEL_SNAPSHOT_REUSE_MAX_AGE_MS = 5 * 60 * 1000;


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


/**
 * Panel fast path: returns the caller's most recent persisted snapshot when
 * it is still fresh (5 minutes by default). Opening the issue panel then
 * avoids repeating the expensive Jira/Confluence/Teamwork Graph/Bitbucket
 * discovery on every visit; the explicit Refresh button still forces a new
 * discovery through discoverContext.
 *
 * Code evidence is revalidated for the current user before it is returned.
 */
export function createLatestContextHandler({
  snapshotRepository,
  sanitizeSnapshotForRequest = snapshot => snapshot,
  analyze = runAnalysis,
  maxAgeMs = PANEL_SNAPSHOT_REUSE_MAX_AGE_MS,
  now = () => Date.now(),
  logger = console
}) {

  if (!snapshotRepository) {
    throw new Error('Latest context handling requires snapshot storage.');
  }

  return async function handleLatestContext(request) {

    const issueKey = request?.context?.extension?.issue?.key;
    const cloudId = request?.context?.cloudId;
    const accountId = request?.context?.accountId;

    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      throw new Error('Jira issue context unavailable.');
    }
    if (typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('Authenticated account context unavailable.');
    }

    let stored;
    try {
      stored = await snapshotRepository.getLatest(accountId, issueKey);
    } catch {
      return { success: true, available: false, reason: 'SNAPSHOT_UNAVAILABLE' };
    }

    if (!stored?.snapshot || !stored.createdAt) {
      return { success: true, available: false, reason: 'NO_RECENT_SNAPSHOT' };
    }

    const createdAtMs = Date.parse(stored.createdAt);
    const ageMs = now() - createdAtMs;
    if (!Number.isFinite(createdAtMs) || ageMs < -60000 || ageMs > maxAgeMs) {
      return { success: true, available: false, reason: 'SNAPSHOT_STALE' };
    }

    const candidate = stored.snapshot;
    const candidateKey = candidate?.context?.jira?.issue?.key;
    if (
      candidateKey !== issueKey ||
      !['valid', 'valid-with-limitations'].includes(candidate.validation?.status) ||
      candidate.validation?.graphIntegrity !== 'passed'
    ) {
      return { success: true, available: false, reason: 'SNAPSHOT_NOT_USABLE' };
    }

    let safeSnapshot;
    try {
      safeSnapshot = await sanitizeSnapshotForRequest(candidate, {
        accountId,
        cloudId
      });
    } catch {
      safeSnapshot = sanitizeSnapshotForCodeAccess(candidate, {
        allowed: false,
        reasonCode: 'AUTHORIZATION_CHECK_FAILED'
      });
    }

    const snapshot = {
      ...safeSnapshot,
      persistence: {
        status: 'persisted',
        snapshotId: stored.snapshotId,
        issueKey,
        createdAt: stored.createdAt,
        expiresAt: stored.expiresAt || null
      },
      contextMode: 'reused-recent-snapshot',
      reusedFromStorage: true
    };

    try {
      snapshot.analysis = analyze(snapshot, { modules: ['M1'] });
    } catch (error) {
      logger.error?.(
        '[ChangeLens M0] Cached snapshot analysis failed.',
        error?.name || 'Error'
      );
      snapshot.analysis = {
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        status: 'failed',
        modules: {}
      };
    }

    return snapshot;
  };
}
