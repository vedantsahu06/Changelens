/**
 * Shared context-snapshot handling for the ChangeLens Rovo actions.
 *
 * All three Rovo actions (M0 context discovery, M1 Blast Radius and M2
 * Incident Memory) work from the same M0 context snapshot. Running M0
 * discovery is the expensive part (dozens of Jira, Confluence and JSM
 * requests), so a Rovo conversation that calls several actions in a row
 * should discover the context once and reuse it.
 *
 * This service:
 *
 *   - checks the platform-provided cloud context against the installation,
 *   - runs M0 discovery and verifies the discovered issue identity and the
 *     snapshot integrity (the same checks every action applied before),
 *   - persists the snapshot for the authenticated user (best effort for M0,
 *     required for M2, which loads it back from storage), and
 *   - reuses the caller's latest snapshot only while it is FRESH. A stale
 *     snapshot could miss links, incidents or documents added since, which
 *     would make the assistant's answer inaccurate.
 *
 * Dependencies are injected so it can be tested without Forge.
 */

import {
  guardSnapshotCodeAccess,
  hasSnapshotCodeAccessChecker
} from '../../shared/utils/snapshot-code-access.js';
import {
  resolveRovoIdentity
} from '../../modules/code-intelligence/utils/identity.js';


export const DEFAULT_SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;

// A panel-collected snapshot can be reused by Rovo for up to an hour when
// Forge's Rovo invocation context cannot see the resolver's external-auth
// grant. Explicit ChangeLens disconnect still fails closed.
export const PANEL_SNAPSHOT_FALLBACK_MAX_AGE_MS = 60 * 60 * 1000;


function hasUsableCodeEvidence(snapshot) {
  const code = snapshot?.context?.codeContext;
  return Boolean(
    code &&
    ['collected', 'partial'].includes(code.status) &&
    Array.isArray(code.repositories) &&
    code.repositories.length > 0
  );
}


/**
 * A stored snapshot can only be reused for an action when it still describes
 * the authorized issue and passed context integrity validation. This mirrors
 * the checks applied to a newly discovered snapshot.
 */
export function isUsableStoredSnapshot(snapshot, authorization) {
  const issueId = snapshot?.context?.jira?.issue?.id;
  return Boolean(
    issueId &&
    String(issueId) === String(authorization?.issueId) &&
    ['valid', 'valid-with-limitations'].includes(snapshot.validation?.status) &&
    snapshot.validation?.graphIntegrity === 'passed'
  );
}


/**
 * Reused snapshots are read back from storage without the transient
 * `persistence` marker written by the original discovery request. Re-attach
 * it so analyzers created with `runAnalysis(snapshot)` emit module results
 * linked to the actual persisted snapshot ID instead of an unpersisted hash.
 */
export function attachStoredPersistence(snapshot, stored) {
  if (!snapshot || !stored?.snapshotId) return snapshot;
  if (
    snapshot.persistence?.status === 'persisted' &&
    snapshot.persistence.snapshotId === stored.snapshotId
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    persistence: {
      status: 'persisted',
      snapshotId: stored.snapshotId,
      issueKey: snapshot.issueKey || null,
      createdAt: stored.createdAt || null,
      expiresAt: stored.expiresAt || snapshot.persistence?.expiresAt || null
    }
  };
}

const CLOUD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


/**
 * Builds the standard failure object used by the Rovo actions.
 */
export function rovoFailure(module, code, message) {

  return {
    success: false,
    module,
    status: 'failed',
    error: { code, message }
  };

}


/**
 * True when a stored snapshot record is recent enough to reuse.
 *
 * @param {object} stored   Result of SnapshotRepository.getLatest().
 * @param {number} maxAgeMs Maximum age in milliseconds.
 * @param {number} now      Current time (injectable for tests).
 */
export function isFreshSnapshot(stored, maxAgeMs, now = Date.now()) {

  if (!stored?.snapshot) return false;

  const createdAt = Date.parse(stored.createdAt);

  if (!Number.isFinite(createdAt)) return false;

  const age = now - createdAt;

  return age >= 0 && age <= maxAgeMs;

}


/**
 * Verifies the cloud context the platform supplied with the action call.
 * Returns a failure object, or null when the cloud context is usable.
 */
export function verifyCloudContext(module, payload, context) {

  const cloudId = payload?.context?.cloudId;

  if (typeof cloudId !== 'string' || !CLOUD_ID_PATTERN.test(cloudId)) {
    return rovoFailure(
      module,
      'CLOUD_CONTEXT_UNAVAILABLE',
      'The Atlassian cloud context is unavailable.'
    );
  }

  const installationCloudIds = Array.isArray(context?.installation?.contexts)
    ? context.installation.contexts.map(item => item?.cloudId).filter(Boolean)
    : [];

  if (
    installationCloudIds.length > 0 &&
    !installationCloudIds.includes(cloudId)
  ) {
    return rovoFailure(
      module,
      'CLOUD_CONTEXT_MISMATCH',
      'The cloud context does not match the installation.'
    );
  }

  return null;

}


/**
 * Runs M0 discovery for an authorised issue and verifies the result.
 *
 * @returns {Promise<{snapshot: object} | {failure: object}>}
 */
export async function discoverVerifiedSnapshot({
  module,
  authorization,
  payload,
  context,
  contextDiscoveryService,
  userAssociations = []
}) {

  const cloudFailure = verifyCloudContext(module, payload, context);

  if (cloudFailure) return { failure: cloudFailure };

  const identity = resolveRovoIdentity({ authorization, payload, context });

  const snapshot = await contextDiscoveryService.discover(
    authorization.issueKey,
    payload.context.cloudId,
    { identity, userAssociations }
  );

  // Reject a snapshot for a different issue than the one authorised.
  if (
    !snapshot?.context?.jira?.issue?.id ||
    String(snapshot.context.jira.issue.id) !== String(authorization.issueId)
  ) {
    return {
      failure: rovoFailure(
        module,
        'CONTEXT_IDENTITY_MISMATCH',
        'The discovered context does not match the authorized issue.'
      )
    };
  }

  // Reject snapshots that failed integrity validation.
  if (
    !['valid', 'valid-with-limitations'].includes(snapshot.validation?.status) ||
    snapshot.validation?.graphIntegrity !== 'passed'
  ) {
    return {
      failure: rovoFailure(
        module,
        'CONTEXT_VALIDATION_FAILED',
        'Engineering context failed integrity validation.'
      )
    };
  }

  // A fresh collection that successfully authorized the user and read
  // repositories already proves current code access. Re-checking
  // hasCredentials immediately can hit a transient false negative and hide
  // code that was just collected. Failed/empty collections still pass
  // through the fail-closed revalidation hook.
  const code = snapshot?.context?.codeContext;
  const collectedWithAccess = Boolean(
    code &&
    ['collected', 'partial'].includes(code.status) &&
    Array.isArray(code.repositories) &&
    code.repositories.length > 0
  );

  const guardedSnapshot = collectedWithAccess
    ? snapshot
    : await guardSnapshotCodeAccess(snapshot, identity);

  return { snapshot: guardedSnapshot, codeAccessChecked: true };

}


/**
 * Returns a usable snapshot for an analytical action (M1, M2): the caller's
 * latest snapshot when it is fresh, otherwise a newly discovered and
 * persisted one.
 *
 * @returns {Promise<{snapshot, snapshotId, contextMode, persisted} | {failure}>}
 */
export async function resolveAnalysisSnapshot({
  module,
  authorization,
  payload,
  context,
  snapshotRepository,
  contextDiscoveryService,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  requirePersistence = false,
  userAssociations = [],
  logger = console
}) {

  // The platform-supplied cloud context must be valid for every action,
  // including one that reuses a fresh snapshot. Check it before touching
  // storage so a mismatched installation never reads another context.
  const cloudFailure = verifyCloudContext(module, payload, context);

  if (cloudFailure) return { failure: cloudFailure };

  const existing = snapshotRepository
    ? await snapshotRepository
        .getLatest(authorization.accountId, authorization.issueKey)
        .catch(() => null)
    : null;

  if (isFreshSnapshot(existing, maxAgeMs)) {
    if (!isUsableStoredSnapshot(existing.snapshot, authorization)) {
      return {
        failure: rovoFailure(
          module,
          'CONTEXT_VALIDATION_FAILED',
          'The stored issue context could not be verified. Refresh the ChangeLens panel and try again.'
        )
      };
    }
    const identity = resolveRovoIdentity({ authorization, payload, context });
    const hadCode = Boolean(existing.snapshot?.context?.codeContext);
    const storedSnapshot = attachStoredPersistence(existing.snapshot, existing);
    const guarded = await guardSnapshotCodeAccess(storedSnapshot, identity, {
      allowRecentPanelSnapshot: true
    });
    return {
      snapshot: guarded,
      snapshotId: existing.snapshotId,
      snapshotCreatedAt: existing.createdAt,
      contextMode: 'reused-recent-snapshot',
      persisted: true,
      codeAccessChecked: hadCode && hasSnapshotCodeAccessChecker()
    };
  }

  const discovered = await discoverVerifiedSnapshot({
    module,
    authorization,
    payload,
    context,
    contextDiscoveryService,
    userAssociations
  });

  if (discovered.failure) return discovered;

  let snapshot = discovered.snapshot;

  // In a Rovo invocation Forge can hide the user's external-auth grant from
  // `hasCredentials()` (while the Jira panel resolver sees it). When fresh
  // discovery therefore lacks code evidence, fall back to a recent snapshot
  // that the ChangeLens panel collected for the same account + issue. The
  // access guard still blocks explicit disconnect.
  if (
    !hasUsableCodeEvidence(snapshot) &&
    existing?.snapshot &&
    isUsableStoredSnapshot(existing.snapshot, authorization) &&
    hasUsableCodeEvidence(existing.snapshot) &&
    isFreshSnapshot(existing, Math.max(maxAgeMs, PANEL_SNAPSHOT_FALLBACK_MAX_AGE_MS))
  ) {
    const identity = resolveRovoIdentity({ authorization, payload, context });
    const storedSnapshot = attachStoredPersistence(existing.snapshot, existing);
    const guardedFallback = await guardSnapshotCodeAccess(
      storedSnapshot,
      identity,
      { allowRecentPanelSnapshot: true }
    );
    if (hasUsableCodeEvidence(guardedFallback)) {
      return {
        snapshot: guardedFallback,
        snapshotId: existing.snapshotId,
        snapshotCreatedAt: existing.createdAt,
        contextMode: 'reused-panel-snapshot',
        persisted: true,
        codeAccessChecked: true
      };
    }
  }

  let persistence = null;

  if (snapshotRepository) {
    try {
      persistence = await snapshotRepository.save(
        snapshot,
        authorization.accountId
      );
    } catch (error) {
      // M1 can analyse an unpersisted snapshot; M2 loads it from storage.
      logger.warn?.(
        `[ChangeLens:Rovo] ${module} snapshot was not persisted.`,
        error?.name || 'Error'
      );

      if (requirePersistence) throw error;
    }
  }

  if (persistence?.snapshotId) {
    snapshot.persistence = { status: 'persisted', ...persistence };
  }

  return {
    snapshot,
    snapshotId: persistence?.snapshotId ?? null,
    snapshotCreatedAt: persistence?.createdAt ?? snapshot.generatedAt ?? null,
    contextMode: 'fresh-discovery',
    persisted: Boolean(persistence?.snapshotId),
    // Fresh discovery enforced authorization through the collection itself
    // (or failed closed in discoverVerifiedSnapshot).
    codeAccessChecked: discovered.codeAccessChecked !== false
  };

}
