/**
 * Rovo action service for S3 — Knowledge Retention.
 *
 *   get-retained-knowledge (GET)  Verified outcomes retained for future
 *                                 changes, what is waiting for a person's
 *                                 sign-off, and retained outcomes from
 *                                 earlier changes that relate to this one.
 *                                 Read only.
 *
 * Rovo cannot retain or withdraw an outcome: that is a person's explicit
 * sign-off in the panel. Same security model as the other ChangeLens
 * actions (issue authorised for the invocation principal, snapshot owned
 * by that user, retained outcomes filtered for that user's Jira access).
 */

import {
  createReleaseConfidenceRequestHandler
} from '../../modules/release-confidence/services/release-confidence-request.service.js';

import {
  serializeKnowledgeForRovo
} from './knowledge-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';


const failure = (code, message) => rovoFailure('S3', code, message);

const MAX_RESPONSE_BYTES = 64 * 1024;


export function createGetRetainedKnowledgeAction({
  authorizationService,
  snapshotRepository,
  contextDiscoveryService,
  postmortemSearchAdapter = null,
  retainedOutcomesProvider = null,
  governanceProvider = null,
  loadWorkflow,
  requestHandler = null,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  logger = console
}) {

  const handleRequest = requestHandler || createReleaseConfidenceRequestHandler({
    snapshotRepository,
    postmortemSearchAdapter,
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow,
    logger
  });

  return async function getRetainedKnowledgeForRovo(payload, context) {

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
        module: 'S3',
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

      if (!response?.remediation && !response?.knowledge) {
        return failure(
          response?.error?.code || 'KNOWLEDGE_STATUS_FAILED',
          response?.error?.message || 'Unable to read retained knowledge for this issue.'
        );
      }

      const result = {
        success: true,
        module: 'S3',
        issueKey: authorization.issueKey,
        knowledge: serializeKnowledgeForRovo({
          knowledge: response.knowledge,
          mitigation: response.mitigation
        })
      };

      return Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_RESPONSE_BYTES
        ? failure('RESPONSE_SIZE_LIMIT', 'The retained knowledge exceeds the assistant response limit.')
        : result;

    } catch (error) {

      logger.error?.('[ChangeLens:Rovo] Retained knowledge failed', error?.name || 'Error');

      return failure('KNOWLEDGE_STATUS_FAILED', 'Unable to read retained knowledge for this issue.');

    }

  };

}
