/**
 * Rovo action service for M1 — Blast Radius.
 *
 * Follows the same security model as the M0 and M2 Rovo actions:
 *
 *   1. Validate the requested Jira issue key.
 *   2. Authorise the issue for the invocation principal (never trusting
 *      identity supplied in the payload).
 *   3. Reuse the caller's latest context snapshot while it is fresh
 *      (for example one the context discovery action just created in the
 *      same conversation); otherwise run M0 discovery, verify issue
 *      identity and integrity, and persist the snapshot.
 *   4. Run M1 through the shared analysis orchestrator (the same code path
 *      as the Jira issue panel).
 *   5. Return a bounded, serialised result.
 *
 * Dependencies are injected so the service can be tested without Forge.
 */

import {
  runAnalysis
} from '../../orchestrator/analysis.orchestrator.js';

import {
  serializeBlastRadiusForRovo
} from './blast-radius-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';


const DEFAULT_MAX_RESPONSE_BYTES = 128 * 1024;

const failure = (code, message) => rovoFailure('M1', code, message);


export function createBlastRadiusAction({
  authorizationService,
  snapshotRepository = null,
  contextDiscoveryService,
  analyze = snapshot => runAnalysis(snapshot, { modules: ['M1'] }),
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  logger = console
}) {

  return async function analyzeBlastRadiusForRovo(payload, context) {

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
        module: 'M1',
        authorization,
        payload,
        context,
        snapshotRepository,
        contextDiscoveryService,
        maxAgeMs,
        logger
      });

      if (resolved.failure) return resolved.failure;


      const analysis = analyze(resolved.snapshot);

      const moduleResult = analysis?.modules?.M1;

      if (!moduleResult || !['completed', 'partial'].includes(moduleResult.status)) {
        return failure(
          'BLAST_RADIUS_UNAVAILABLE',
          'Blast Radius analysis could not be completed for this issue.'
        );
      }


      const result = {
        success: true,
        module: 'M1',
        status: moduleResult.status,
        issueKey: authorization.issueKey,
        blastRadius: serializeBlastRadiusForRovo(moduleResult),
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
          'Blast Radius analysis exceeds the assistant response limit.'
        );
      }

      return result;

    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Blast Radius failed',
        error?.name || 'Error'
      );

      return failure(
        'BLAST_RADIUS_FAILED',
        'Unable to analyse the blast radius for this issue.'
      );

    }

  };

}
