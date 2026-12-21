/**
 * Rovo action service for S2 — Verification Engine.
 *
 *   get-verification-status (GET)  Verification progress, what is still
 *                                  outstanding, why verifications failed
 *                                  and the proof behind them. Read only.
 *
 * Rovo cannot record or withdraw verification: that is a person's
 * judgement with proof, made in the panel. Same security model as the
 * other ChangeLens actions (issue authorised for the invocation
 * principal, every read as that user).
 */

import {
  createReleaseConfidenceRequestHandler
} from '../../modules/release-confidence/services/release-confidence-request.service.js';

import {
  serializeVerificationForRovo
} from './verification-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';


const failure = (code, message) => rovoFailure('S2', code, message);

const MAX_RESPONSE_BYTES = 64 * 1024;


export function createGetVerificationStatusAction({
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

  return async function getVerificationStatusForRovo(payload, context) {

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
        module: 'S2',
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

      if (!response?.remediation) {
        return failure(
          response?.error?.code || 'VERIFICATION_STATUS_FAILED',
          response?.error?.message || 'Unable to read the verification status for this issue.'
        );
      }

      const result = {
        success: true,
        module: 'S2',
        issueKey: authorization.issueKey,
        verification: serializeVerificationForRovo({
          verification: response.verification,
          mitigation: response.mitigation
        })
      };

      return Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_RESPONSE_BYTES
        ? failure('RESPONSE_SIZE_LIMIT', 'The verification status exceeds the assistant response limit.')
        : result;

    } catch (error) {

      logger.error?.('[ChangeLens:Rovo] Verification status failed', error?.name || 'Error');

      return failure('VERIFICATION_STATUS_FAILED', 'Unable to read the verification status for this issue.');

    }

  };

}
