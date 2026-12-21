/**
 * Rovo action service for M4 — Remediation Intelligence.
 *
 * Follows the same security model as the M0, M1 and M2 Rovo actions:
 *
 *   1. Validate the requested Jira issue key.
 *   2. Authorise the issue for the invocation principal (never trusting
 *      identity supplied in the payload).
 *   3. Reuse the caller's latest persisted context snapshot while it is
 *      fresh; otherwise run M0 discovery, verify issue identity and
 *      integrity, and persist the snapshot (M4 loads it from storage, like
 *      M2).
 *   4. Run M4 through its request handler (the same path as the issue
 *      panel: M2 with postmortem search, then M1 and M4 through the shared
 *      orchestrator).
 *   5. Return a bounded, serialised result.
 *
 * The action is read-only: it proposes a plan and never creates Jira work
 * or approves anything.
 *
 * Dependencies are injected so the service can be tested without Forge.
 */

import {
  createRemediationRequestHandler
} from '../../modules/remediation/services/remediation-request.service.js';

import {
  serializeRemediationForRovo
} from './remediation-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';


const DEFAULT_MAX_RESPONSE_BYTES = 128 * 1024;

const failure = (code, message) => rovoFailure('M4', code, message);


export function createRemediationAction({
  authorizationService,
  snapshotRepository,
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

  const handleRequest = requestHandler || createRemediationRequestHandler({
    snapshotRepository,
    postmortemSearchAdapter,
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow,
    logger
  });


  return async function analyzeRemediationForRovo(payload, context) {

    const startedAt = Date.now();

    try {

      const issueKey =
        authorizationService.normalizeIssueKey(payload?.issueKey) ||
        authorizationService.normalizeIssueKey(payload?.context?.jira?.issueKey);

      if (!issueKey) {
        return failure('INVALID_ISSUE_KEY', 'Provide a valid Jira issue key.');
      }


      const authorization = await authorizationService.authorizeIssue(
        issueKey,
        context
      );

      if (!authorization.authorized) {
        return failure(authorization.code, authorization.message);
      }


      const resolved = await resolveAnalysisSnapshot({
        module: 'M4',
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
          response?.error?.code || 'REMEDIATION_FAILED',
          response?.error?.message || 'Unable to plan remediation for this issue.'
        );
      }


      const result = {
        success: true,
        module: 'M4',
        status: response.result.status,
        issueKey: authorization.issueKey,
        remediation: serializeRemediationForRovo(response.result),
        execution: {
          durationMs: Date.now() - startedAt,
          completedAt: new Date().toISOString(),
          contextMode: resolved.contextMode,
          contextCollectedAt: resolved.snapshotCreatedAt
        }
      };


      const responseBytes = Buffer.byteLength(JSON.stringify(result), 'utf8');

      if (responseBytes > maxResponseBytes) {
        return failure(
          'RESPONSE_SIZE_LIMIT',
          'The remediation plan exceeds the assistant response limit.'
        );
      }

      return result;

    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Remediation failed',
        error?.name || 'Error'
      );

      return failure(
        'REMEDIATION_FAILED',
        'Unable to plan remediation for this issue.'
      );

    }

  };

}
