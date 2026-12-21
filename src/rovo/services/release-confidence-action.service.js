/**
 * Rovo action service for M5 — Release Confidence.
 *
 * Follows the same security model as the M0, M1, M2 and M4 Rovo actions:
 *
 *   1. Validate the requested Jira issue key.
 *   2. Authorise the issue for the invocation principal (never trusting
 *      identity supplied in the payload).
 *   3. Reuse the caller's latest persisted context snapshot while it is
 *      fresh; otherwise run M0 discovery, verify issue identity and
 *      integrity, and persist the snapshot.
 *   4. Run M5 through its request handler (the same path as the issue
 *      panel: M2 with postmortem search, then M1, M3 when available, M4
 *      and M5 in one orchestrator run).
 *   5. Return a bounded, serialised result.
 *
 * The action is read-only apart from the user's own reassessment record:
 * it assesses readiness and never approves or blocks a release.
 */

import {
  createReleaseConfidenceRequestHandler
} from '../../modules/release-confidence/services/release-confidence-request.service.js';

import {
  serializeReleaseConfidenceForRovo
} from './release-confidence-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';


const DEFAULT_MAX_RESPONSE_BYTES = 96 * 1024;

const failure = (code, message) => rovoFailure('M5', code, message);


export function createReleaseConfidenceAction({
  authorizationService,
  snapshotRepository,
  assessmentRepository = null,
  contextDiscoveryService,
  postmortemSearchAdapter = null,
  requestHandler = null,
  // Optional S1 workflow loader, so Rovo sees the approved plan's tracked
  // Jira work exactly like the panel.
  loadWorkflow = null,
  // Optional S3 provider for retained verified outcomes in M2/M4.
  retainedOutcomesProvider = null,
  governanceProvider = null,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  logger = console
}) {

  const handleRequest = requestHandler || createReleaseConfidenceRequestHandler({
    snapshotRepository,
    assessmentRepository,
    postmortemSearchAdapter,
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow,
    logger
  });


  return async function assessReleaseConfidenceForRovo(payload, context) {

    const startedAt = Date.now();

    try {

      const issueKey =
        authorizationService.normalizeIssueKey(payload?.issueKey) ||
        authorizationService.normalizeIssueKey(payload?.context?.jira?.issueKey);

      if (!issueKey) {
        return failure('INVALID_ISSUE_KEY', 'Provide a valid Jira issue key.');
      }


      const authorization = await authorizationService.authorizeIssue(issueKey, context);

      if (!authorization.authorized) {
        return failure(authorization.code, authorization.message);
      }


      const resolved = await resolveAnalysisSnapshot({
        module: 'M5',
        authorization,
        payload,
        context,
        snapshotRepository,
        contextDiscoveryService,
        maxAgeMs,
        requirePersistence: true,
        logger
      });

      if (resolved.failure) return resolved.failure;


      const response = await handleRequest({
        payload: resolved.snapshotId ? { snapshotId: resolved.snapshotId } : {},
        context: handlerContextForRovo({ authorization, payload, context })
      });

      if (!response?.success) {
        return failure(
          response?.error?.code || 'RELEASE_CONFIDENCE_FAILED',
          response?.error?.message || 'Unable to assess release readiness for this issue.'
        );
      }


      const result = {
        success: true,
        module: 'M5',
        status: response.result.status,
        issueKey: authorization.issueKey,
        releaseConfidence: serializeReleaseConfidenceForRovo(response.result),
        execution: {
          durationMs: Date.now() - startedAt,
          completedAt: new Date().toISOString(),
          contextMode: resolved.contextMode,
          contextCollectedAt: resolved.snapshotCreatedAt
        }
      };


      if (Buffer.byteLength(JSON.stringify(result), 'utf8') > maxResponseBytes) {
        return failure(
          'RESPONSE_SIZE_LIMIT',
          'The release readiness assessment exceeds the assistant response limit.'
        );
      }

      return result;

    } catch (error) {

      logger.error?.('[ChangeLens:Rovo] Release confidence failed', error?.name || 'Error');

      return failure(
        'RELEASE_CONFIDENCE_FAILED',
        'Unable to assess release readiness for this issue.'
      );

    }

  };

}
