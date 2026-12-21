import {
  runAnalysis
} from '../../orchestrator/analysis.orchestrator.js';
import {
  sanitizeSnapshotForCodeAccess
} from '../../modules/code-intelligence/utils/snapshot-sanitizer.js';
import {
  resolveRovoIdentity
} from '../../modules/code-intelligence/utils/identity.js';
import {
  guardSnapshotCodeAccess
} from '../../shared/utils/snapshot-code-access.js';
import {
  isFreshSnapshot,
  PANEL_SNAPSHOT_FALLBACK_MAX_AGE_MS
} from './rovo-snapshot.service.js';


const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;


/**
 * Runs M1 — Blast Radius on the discovered snapshot.
 *
 * M1 is deterministic and makes no network calls, so it is cheap to run
 * here. Embedding its headline in the context result means Rovo always
 * has the blast radius when it explains a change, instead of reporting
 * it as missing.
 */
function defaultAnalyzeBlastRadius(snapshot) {
  return runAnalysis(snapshot, { modules: ['M1'] }).modules?.M1 ?? null;
}

const CLOUD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


function failure(code, message) {

  return {
    success: false,
    module: 'M0',
    status: 'failed',
    error: {
      code,
      message
    }
  };

}


export function createContextAction({

  authorizationService,

  contextDiscoveryService,

  evidenceSerializer,

  // Optional: persists the snapshot so the Blast Radius and Incident
  // Memory actions can reuse it in the same conversation instead of
  // running discovery again.
  snapshotRepository = null,

  repositoryAssociationRepository = null,

  bitbucketAuthService = null,

  analyzeBlastRadius = defaultAnalyzeBlastRadius,

  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,

  logger = console

}) {

  return async function discoverEngineeringContext(
    payload,
    context
  ) {

    const startedAt = Date.now();

    try {

      // Resolve the target issue.

      const issueKey =

        authorizationService.normalizeIssueKey(
          payload?.issueKey
        ) ||

        authorizationService.normalizeIssueKey(
          payload?.context?.jira?.issueKey
        );


      if (!issueKey) {

        return failure(
          'INVALID_ISSUE_KEY',
          'Provide a valid Jira issue key.'
        );

      }


      // Authorize using the invocation principal.

      const authorization =
        await authorizationService.authorizeIssue(
          issueKey,
          context
        );


      if (!authorization.authorized) {

        return failure(
          authorization.code,
          authorization.message
        );

      }


      // Resolve platform-provided cloud context.

      const cloudId =
        payload?.context?.cloudId;


      if (
        typeof cloudId !== 'string' ||
        !CLOUD_ID_PATTERN.test(cloudId)
      ) {

        return failure(
          'CLOUD_CONTEXT_UNAVAILABLE',
          'The Atlassian cloud context is unavailable.'
        );

      }


      // Verify installation cloud context
      // where available.

      const installationContexts =
        context?.installation?.contexts;


      const installationCloudIds =
        Array.isArray(installationContexts)

          ? installationContexts
              .map(item => item?.cloudId)
              .filter(Boolean)

          : [];


      if (
        installationCloudIds.length > 0 &&
        !installationCloudIds.includes(cloudId)
      ) {

        return failure(
          'CLOUD_CONTEXT_MISMATCH',
          'The cloud context does not match the installation.'
        );

      }


      logger.log?.(
        '[ChangeLens:Rovo] Discovery started'
      );


      // Execute M0 with the trusted principal so repository-scoped code
      // intelligence is only collected for the acting user. The association
      // lookup must use the same account/cloud ownership scope as the panel.
      const identity = resolveRovoIdentity({ authorization, payload, context });

      let userAssociations = [];
      if (repositoryAssociationRepository?.list) {
        try {
          userAssociations = await repositoryAssociationRepository.list(
            authorization.issueKey,
            identity
          );
        } catch {
          userAssociations = [];
        }
      }

      // Prefer a recent snapshot the ChangeLens panel already collected for
      // this same account + issue. Besides avoiding duplicate M0 work, this
      // works around Forge's Rovo-invocation limitation where external-auth
      // `hasCredentials()` can return false even though the Jira panel
      // resolver is connected. Explicit ChangeLens disconnect fails closed
      // through the access guard.
      let snapshot = null;
      let contextMode = 'fresh-discovery';
      let reusedSnapshotId = null;

      if (snapshotRepository?.getLatest) {
        try {
          const existing = await snapshotRepository.getLatest(
            authorization.accountId,
            authorization.issueKey
          );
          if (isFreshSnapshot(existing, PANEL_SNAPSHOT_FALLBACK_MAX_AGE_MS)) {
            const candidate = await guardSnapshotCodeAccess(
              existing.snapshot,
              identity,
              { allowRecentPanelSnapshot: true }
            );
            const candidateIssueId = candidate?.context?.jira?.issue?.id;
            const candidateValid = candidateIssueId &&
              String(candidateIssueId) === String(authorization.issueId) &&
              ['valid', 'valid-with-limitations'].includes(candidate.validation?.status) &&
              candidate.validation?.graphIntegrity === 'passed';
            if (candidateValid) {
              snapshot = candidate;
              contextMode = 'reused-recent-snapshot';
              reusedSnapshotId = existing.snapshotId || null;
            }
          }
        } catch {
          // Fall back to fresh discovery below.
        }
      }

      if (!snapshot) {
        snapshot = await contextDiscoveryService.discover(
          authorization.issueKey,
          cloudId,
          { identity, userAssociations }
        );
      }

      // Fail closed for code evidence that was not freshly collected with
      // repositories. Fresh successful collection already proved the user's
      // access; a second transient credential check must not strip it.
      const codeContext = snapshot?.context?.codeContext;
      const collectedWithAccess = Boolean(
        codeContext &&
        ['collected', 'partial'].includes(codeContext.status) &&
        Array.isArray(codeContext.repositories) &&
        codeContext.repositories.length > 0
      );
      if (codeContext && bitbucketAuthService && !collectedWithAccess) {
        try {
          const status = await bitbucketAuthService.getConnectionStatus(identity);
          if (!status?.connected) {
            logger.warn?.(
              '[ChangeLens:Rovo] Context code evidence hidden because access is not authorized.',
              JSON.stringify({
                reason: status?.reason || 'AUTHORIZATION_REQUIRED',
                identityComplete: Boolean(identity.accountId && identity.cloudId)
              })
            );
            snapshot = sanitizeSnapshotForCodeAccess(snapshot, {
              allowed: false,
              reasonCode: status?.reason || 'AUTHORIZATION_REQUIRED'
            });
          }
        } catch {
          snapshot = sanitizeSnapshotForCodeAccess(snapshot, {
            allowed: false,
            reasonCode: 'AUTHORIZATION_CHECK_FAILED'
          });
        }
      }


      const discoveredIssue =
        snapshot?.context?.jira?.issue;


      // Reject incorrect issue identity.

      if (
        !discoveredIssue?.id ||

        String(discoveredIssue.id) !==
          String(authorization.issueId)
      ) {

        return failure(
          'CONTEXT_IDENTITY_MISMATCH',
          'The discovered context does not match the authorized issue.'
        );

      }


      // Reject invalid engineering snapshots.

      if (

        !['valid', 'valid-with-limitations']
          .includes(snapshot.validation?.status) ||

        snapshot.validation?.graphIntegrity !==
          'passed'

      ) {

        return failure(
          'CONTEXT_VALIDATION_FAILED',
          'Engineering context failed integrity validation.'
        );

      }


      // Persist the snapshot for this user (best effort). Analysis
      // actions called next in the conversation reuse it.

      let persisted = Boolean(reusedSnapshotId);

      if (snapshotRepository && !reusedSnapshotId) {

        try {

          const persistence = await snapshotRepository.save(
            snapshot,
            authorization.accountId
          );

          persisted = Boolean(persistence?.snapshotId);

          if (persisted) {
            snapshot.persistence = {
              status: 'persisted',
              ...persistence
            };
          }

        } catch (error) {

          logger.error?.(
            '[ChangeLens:Rovo] Snapshot was not persisted',
            error?.name || 'Error'
          );

        }

      }


      // Run M1 — Blast Radius against the same snapshot. A failure here
      // never fails context discovery; the evidence reports it instead.

      let blastRadius = null;

      try {

        blastRadius = analyzeBlastRadius(snapshot);

      } catch (error) {

        logger.error?.(
          '[ChangeLens:Rovo] Blast Radius failed',
          error?.name || 'Error'
        );

      }


      // Generate bounded evidence.

      const evidence =
        evidenceSerializer.serialize(snapshot, { blastRadius });


      const result = {

        success: true,

        module: 'M0',

        status: snapshot.validation.status,

        issueKey: authorization.issueKey,

        evidence,

        execution: {

          durationMs:
            Date.now() - startedAt,

          completedAt:
            new Date().toISOString(),

          contextMode,

          persisted

        }

      };


      // Enforce response size limit.

      const responseBytes =
        Buffer.byteLength(
          JSON.stringify(result),
          'utf8'
        );


      if (responseBytes > maxResponseBytes) {

        return failure(
          'RESPONSE_SIZE_LIMIT',
          'Engineering context exceeds the assistant response limit.'
        );

      }


      logger.log?.(
        '[ChangeLens:Rovo] Discovery completed',
        JSON.stringify({
          durationMs: result.execution.durationMs,
          responseBytes,
          contextMode,
          validationStatus:
            snapshot.validation.status
        })
      );


      return result;


    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Discovery failed',
        error?.name || 'Error'
      );


      return failure(
        'CONTEXT_DISCOVERY_FAILED',
        'Unable to collect authorized engineering context.'
      );

    }

  };

}