/**
 * Rovo action service for M2 — Incident Memory.
 *
 * Follows the same security model as the existing M0 Rovo action:
 *
 *   1. Validate the requested Jira issue key.
 *   2. Authorise the issue for the invocation principal (never trusting
 *      identity supplied in the payload).
 *   3. Reuse the caller's latest persisted context snapshot while it is
 *      fresh (see rovo-snapshot.service.js). Otherwise run M0 discovery,
 *      verify issue identity and integrity, and persist the snapshot so
 *      the M2 result has a snapshot identity.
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

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';


const DEFAULT_MAX_RESPONSE_BYTES = 128 * 1024;

const failure = (code, message) => rovoFailure('M2', code, message);


export function createIncidentMemoryAction({
  authorizationService,
  snapshotRepository,
  contextDiscoveryService,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  retainedOutcomesProvider = null,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  logger = console
}) {

  const handleRequest = createIncidentMemoryRequestHandler({
    snapshotRepository,
    postmortemSearchAdapter,
    knowledgeRepository,
    retainedOutcomesProvider,
    logger
  });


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


      // Reuse the caller's latest snapshot only while it is fresh (for
      // example one the context discovery action just created in this
      // conversation). An old snapshot could miss links, incidents or
      // postmortems added since, so it is rediscovered and persisted.
      // M2 loads the snapshot back from storage, so persistence is
      // required here.

      const resolved = await resolveAnalysisSnapshot({
        module: 'M2',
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

      const contextMode = resolved.contextMode;


      const response = await handleRequest({
        payload: {},
        context: handlerContextForRovo({ authorization, payload, context })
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
          contextMode,
          contextCollectedAt: resolved.snapshotCreatedAt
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
