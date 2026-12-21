/**
 * Rovo action service for Bitbucket Code Intelligence (M0 subsystem).
 *
 * Read-only: authorizes the Jira issue for the invocation principal,
 * resolves a fresh/recent snapshot, revalidates Bitbucket access before
 * returning stored code evidence, and emits a bounded redacted view that
 * omits raw source content.
 */

import {
  resolveAnalysisSnapshot,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  serializeCodeIntelligenceForRovo,
  CODE_INTERPRETATION
} from './code-intelligence-serializer.service.js';
import {
  sanitizeSnapshotForCodeAccess
} from '../../modules/code-intelligence/utils/snapshot-sanitizer.js';
import {
  resolveRovoIdentity
} from '../../modules/code-intelligence/utils/identity.js';


const DEFAULT_MAX_RESPONSE_BYTES = 128 * 1024;

const REASON_TEXT = Object.freeze({
  NO_REPOSITORY_ASSOCIATION: 'No Bitbucket repository is associated with this issue yet. Add one in the ChangeLens panel or link a Bitbucket pull request.',
  NOT_CONFIGURED: 'Bitbucket Code Intelligence is not configured for this app.',
  AUTHORIZATION_REQUIRED: 'Bitbucket is not connected for this user, or Rovo could not see a recent ChangeLens panel snapshot. Open the ChangeLens panel for this issue, confirm Bitbucket shows Connected, click Refresh, then ask again.',
  AUTHORIZATION_UNAVAILABLE: 'Bitbucket authorization is not configured for this app.',
  REPOSITORY_ACCESS_DENIED: 'The acting user does not have access to the associated Bitbucket repository.',
  DISCONNECTED: 'Bitbucket access was disconnected in ChangeLens.',
  AUTHORIZATION_EXPIRED: 'Bitbucket authorization expired; reconnect Bitbucket in the ChangeLens panel.',
  RESOURCE_NOT_FOUND: 'The associated Bitbucket repository, branch, commit or pull request was not found.',
  RATE_LIMITED: 'Bitbucket rate-limited the request; try again later.',
  REQUEST_BUDGET_EXHAUSTED: 'The bounded Bitbucket request budget was exhausted before all code could be inspected.',
  PROVIDER_TIMEOUT: 'Bitbucket did not respond within the configured timeout.',
  SOURCE_COLLECTION_FAILED: 'Repository source code could not be fully retrieved.',
  REPOSITORY_DISCOVERY_FAILED: 'Accessible Bitbucket repositories could not be discovered.',
  NO_CONTEXT_SNAPSHOT: 'No context snapshot is available for this issue yet.'
});


function explanationFor(source) {
  const reasonCode = source?.reasonCode || null;
  if (reasonCode && REASON_TEXT[reasonCode]) return REASON_TEXT[reasonCode];
  if (source?.status === 'not_integrated') {
    return 'No authorized Bitbucket code context was collected for this issue.';
  }
  return null;
}


const failure = (code, message) => rovoFailure('M0', code, message);


export function createCodeIntelligenceAction({
  authorizationService,
  snapshotRepository,
  contextDiscoveryService,
  repositoryAssociationRepository = null,
  bitbucketAuthService = null,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  logger = console
}) {

  return async function analyzeCodeIntelligenceForRovo(payload, context) {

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

      const resolved = await resolveAnalysisSnapshot({
        module: 'M0',
        authorization,
        payload,
        context,
        snapshotRepository,
        contextDiscoveryService,
        maxAgeMs,
        requirePersistence: false,
        userAssociations,
        logger
      });

      if (resolved.failure) return resolved.failure;

      if (
        !resolved.snapshot?.context?.jira?.issue?.id ||
        String(resolved.snapshot.context.jira.issue.id) !== String(authorization.issueId)
      ) {
        return failure(
          'CONTEXT_IDENTITY_MISMATCH',
          'The discovered context does not match the authorized issue.'
        );
      }

      if (
        !['valid', 'valid-with-limitations'].includes(resolved.snapshot.validation?.status) ||
        resolved.snapshot.validation?.graphIntegrity !== 'passed'
      ) {
        return failure(
          'CONTEXT_VALIDATION_FAILED',
          'Engineering context failed integrity validation.'
        );
      }

      let snapshot = resolved.snapshot;

      // Snapshot reuse was already revalidated by resolveAnalysisSnapshot;
      // only re-check here when that hook was not available (unit callers or
      // a snapshot without code evidence).
      if (
        bitbucketAuthService &&
        snapshot?.context?.codeContext &&
        !resolved.codeAccessChecked
      ) {
        try {
          const status = await bitbucketAuthService.getConnectionStatus(identity);
          if (!status?.connected) {
            logger.warn?.(
              '[ChangeLens:Rovo] Code Intelligence access revalidation denied.',
              JSON.stringify({
                reason: status?.reason || 'AUTHORIZATION_REQUIRED',
                contextMode: resolved.contextMode || null,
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

      const codeContext = snapshot?.context?.codeContext || null;
      const source = snapshot?.sources?.bitbucket || {
        status: 'not_integrated',
        provider: 'bitbucket',
        reasonCode: 'NOT_CONFIGURED'
      };

      const explanation = explanationFor(source)
        || 'No authorized Bitbucket code context is available for this issue.';

      const codeIntelligence = codeContext
        ? serializeCodeIntelligenceForRovo(codeContext, { compact: false })
        : {
            provider: 'bitbucket',
            readOnly: true,
            status: source.status || 'not_integrated',
            explanation,
            summary: {
              repositories: 0,
              pullRequests: 0,
              commits: 0,
              changedFiles: 0,
              sourceFiles: 0,
              symbolsExtracted: 0,
              changedSymbols: 0,
              findings: 0,
              dependenciesResolved: 0,
              dependencyGraphComplete: false,
              truncated: false
            },
            repositories: [],
            pullRequests: [],
            commits: [],
            changedFiles: [],
            sourceFiles: [],
            symbols: [],
            changedSymbols: [],
            findings: [],
            dependencies: [],
            historicalChanges: [],
            coverage: null,
            warnings: source?.reasonCode
              ? [{ code: source.reasonCode, message: explanation }]
              : [],
            missingInformation: source?.reasonCode
              ? [{ code: source.reasonCode, message: explanation }]
              : [],
            retrievalErrors: source?.reasonCode
              ? [{ code: source.reasonCode, message: explanation }]
              : [],
            interpretation: CODE_INTERPRETATION
          };

      // Actual Forge credential state / provider account for the acting user.
      // This metadata call never grants or strips evidence by itself; stored
      // evidence revalidation already ran in the snapshot access guard.
      const evidenceAvailable = Boolean(
        codeContext &&
        (codeContext.repositories || []).length > 0 &&
        ['collected', 'partial'].includes(codeContext.status)
      );
      let connectionStatus;
      if (bitbucketAuthService?.getConnectionStatus) {
        try {
          const status = await bitbucketAuthService.getConnectionStatus(identity);
          const providerUnavailableInRovo = ['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_UNAVAILABLE']
            .includes(status?.reason);
          // Rovo action invocations can fail to see the user's Forge
          // external-auth grant while the Jira panel resolver sees it. If a
          // recent panel snapshot supplied valid code evidence and explicit
          // disconnect did not block it, report that validated state rather
          // than claiming connected=false and contradicting the evidence.
          const effectiveConnected = Boolean(status?.connected) ||
            (evidenceAvailable && providerUnavailableInRovo);
          connectionStatus = {
            provider: 'bitbucket',
            connected: effectiveConnected,
            reason: effectiveConnected ? null : (status?.reason || 'AUTHORIZATION_REQUIRED'),
            account: status?.account || null,
            source: status?.connected
              ? 'forge-external-auth'
              : effectiveConnected
                ? 'recent-panel-snapshot'
                : 'forge-external-auth'
          };
        } catch (error) {
          connectionStatus = {
            provider: 'bitbucket',
            connected: evidenceAvailable,
            reason: evidenceAvailable ? null : (error?.code || 'CONNECTION_CHECK_FAILED'),
            account: null,
            source: evidenceAvailable ? 'recent-panel-snapshot' : 'forge-external-auth'
          };
        }
      } else {
        connectionStatus = {
          provider: 'bitbucket',
          connected: Boolean(codeContext && (codeContext.repositories || []).length > 0),
          reason: codeContext ? null : (source?.reasonCode || 'AUTHORIZATION_REQUIRED'),
          account: null,
          source: 'code-context'
        };
      }

      const missingInformation = codeIntelligence.missingInformation ||
        codeIntelligence.warnings || [];
      const retrievalErrors = codeIntelligence.retrievalErrors || [];

      // Structured, grounded evidence block consumed by the dedicated
      // get-bitbucket-change-evidence Rovo action (and kept alongside the
      // existing analyze-code-intelligence payload for compatibility).
      const bitbucketEvidence = {
        issueKey: authorization.issueKey,
        connectionStatus,
        repositories: codeIntelligence.repositories,
        pullRequests: codeIntelligence.pullRequests,
        commits: codeIntelligence.commits || [],
        changedFiles: codeIntelligence.changedFiles,
        sourceEvidence: {
          files: codeIntelligence.sourceFiles || [],
          symbols: codeIntelligence.symbols || [],
          changedSymbols: codeIntelligence.changedSymbols,
          basis: 'Bitbucket repository metadata, changed files, AST symbols and deterministic code-risk evidence; raw source content is not returned.'
        },
        symbols: codeIntelligence.symbols || [],
        changedSymbols: codeIntelligence.changedSymbols,
        dependencies: codeIntelligence.dependencies,
        codeRisks: codeIntelligence.findings,
        missingInformation,
        retrievalErrors,
        coverage: codeIntelligence.coverage,
        warnings: codeIntelligence.warnings
      };

      const result = {
        success: true,
        module: 'M0',
        status: codeContext?.status || source.status || 'not_integrated',
        issueKey: authorization.issueKey,
        connectionStatus,
        codeIntelligence,
        bitbucketEvidence,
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
          'Code Intelligence analysis exceeds the assistant response limit.'
        );
      }

      return result;

    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Code Intelligence failed',
        error?.name || 'Error'
      );

      return failure(
        'CODE_INTELLIGENCE_FAILED',
        'Unable to analyze Bitbucket code intelligence for this issue.'
      );

    }

  };

}
