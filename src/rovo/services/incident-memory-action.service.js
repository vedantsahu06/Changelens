/**
 * Rovo action service for M2 — Incident Memory.
 *
 * Follows the same security model as the existing M0 Rovo action:
 *
 *   1. Validate the requested Jira issue key.
 *   2. Authorise the issue for the invocation principal (never trusting
 *      identity supplied in the payload).
 *   3. Reuse the caller's latest persisted context snapshot. When none
 *      exists, run M0 discovery, verify issue identity and integrity, and
 *      persist the snapshot so the M2 result has a snapshot identity.
 *   4. Run M2 through its request handler (same path as the issue panel).
 *   5. Return a bounded, serialised result.
 *
 * Dependencies are injected so the service can be tested without Forge.
 */

import {
  createIncidentMemoryRequestHandler
} from '../../modules/incident-memory/index.js';

import {
  serializeIncidentMemoryForRovo
} from './incident-memory-serializer.service.js';


const DEFAULT_MAX_RESPONSE_BYTES = 128 * 1024;

const CLOUD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


function failure(code, message) {

  return {
    success: false,
    module: 'M2',
    status: 'failed',
    error: { code, message }
  };

}


export function createIncidentMemoryAction({
  authorizationService,
  snapshotRepository,
  contextDiscoveryService,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  logger = console
}) {

  const handleRequest = createIncidentMemoryRequestHandler({
    snapshotRepository,
    postmortemSearchAdapter,
    knowledgeRepository,
    logger
  });


  /**
   * Runs M0 discovery and persists the snapshot for the caller.
   */
  async function discoverAndPersist(authorization, payload, context) {

    const cloudId = payload?.context?.cloudId;

    if (typeof cloudId !== 'string' || !CLOUD_ID_PATTERN.test(cloudId)) {
      return failure(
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
      return failure(
        'CLOUD_CONTEXT_MISMATCH',
        'The cloud context does not match the installation.'
      );
    }

    const snapshot = await contextDiscoveryService.discover(
      authorization.issueKey,
      cloudId
    );

    if (
      !snapshot?.context?.jira?.issue?.id ||
      String(snapshot.context.jira.issue.id) !== String(authorization.issueId)
    ) {
      return failure(
        'CONTEXT_IDENTITY_MISMATCH',
        'The discovered context does not match the authorized issue.'
      );
    }

    if (
      !['valid', 'valid-with-limitations'].includes(snapshot.validation?.status) ||
      snapshot.validation?.graphIntegrity !== 'passed'
    ) {
      return failure(
        'CONTEXT_VALIDATION_FAILED',
        'Engineering context failed integrity validation.'
      );
    }

    await snapshotRepository.save(snapshot, authorization.accountId);

    return null;

  }


  return async function analyzeIncidentMemoryForRovo(payload, context) {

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


      // Reuse the caller's latest snapshot, or create one.

      let contextMode = 'persisted-snapshot';

      const existing = await snapshotRepository
        .getLatest(authorization.accountId, authorization.issueKey)
        .catch(() => null);

      if (!existing?.snapshot) {

        const discoveryFailure = await discoverAndPersist(
          authorization,
          payload,
          context
        );

        if (discoveryFailure) {
          return discoveryFailure;
        }

        contextMode = 'fresh-discovery';

      }


      const response = await handleRequest({
        payload: {},
        context: {
          accountId: authorization.accountId,
          extension: { issue: { key: authorization.issueKey } }
        }
      });

      if (!response.success) {
        return failure(response.error.code, response.error.message);
      }


      const result = {
        success: true,
        module: 'M2',
        status: response.result.status,
        issueKey: authorization.issueKey,
        incidentMemory: serializeIncidentMemoryForRovo(response.result),
        execution: {
          durationMs: Date.now() - startedAt,
          completedAt: new Date().toISOString(),
          contextMode
        }
      };


      const responseBytes = Buffer.byteLength(JSON.stringify(result), 'utf8');

      if (responseBytes > maxResponseBytes) {
        return failure(
          'RESPONSE_SIZE_LIMIT',
          'Incident Memory analysis exceeds the assistant response limit.'
        );
      }

      return result;

    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Incident Memory failed',
        error?.name || 'Error'
      );

      return failure(
        'INCIDENT_MEMORY_FAILED',
        'Unable to analyse incident history for this issue.'
      );

    }

  };

}
