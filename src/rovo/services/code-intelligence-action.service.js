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

      const buildResult = (currentCodeIntelligence, { responseCompacted = false } = {}) => {
        const missingInformation = currentCodeIntelligence.missingInformation ||
          currentCodeIntelligence.warnings || [];
        const retrievalErrors = currentCodeIntelligence.retrievalErrors || [];

        // Structured, grounded evidence block consumed by the dedicated
        // get-bitbucket-change-evidence Rovo action (and kept alongside the
        // existing analyze-code-intelligence payload for compatibility).
        const bitbucketEvidence = {
          issueKey: authorization.issueKey,
          connectionStatus,
          repositories: currentCodeIntelligence.repositories,
          pullRequests: currentCodeIntelligence.pullRequests,
          commits: currentCodeIntelligence.commits || [],
          changedFiles: currentCodeIntelligence.changedFiles,
          sourceEvidence: {
            files: currentCodeIntelligence.sourceFiles || [],
            symbols: currentCodeIntelligence.symbols || [],
            changedSymbols: currentCodeIntelligence.changedSymbols,
            basis: 'Bitbucket repository metadata, changed files, AST symbols and deterministic code-risk evidence; raw source content is not returned.'
          },
          symbols: currentCodeIntelligence.symbols || [],
          changedSymbols: currentCodeIntelligence.changedSymbols,
          dependencies: currentCodeIntelligence.dependencies,
          codeRisks: currentCodeIntelligence.findings,
          missingInformation,
          retrievalErrors,
          coverage: currentCodeIntelligence.coverage,
          warnings: currentCodeIntelligence.warnings
        };

        return {
          success: true,
          module: 'M0',
          status: codeContext?.status || source.status || 'not_integrated',
          issueKey: authorization.issueKey,
          connectionStatus,
          codeIntelligence: currentCodeIntelligence,
          bitbucketEvidence,
          execution: {
            durationMs: Date.now() - startedAt,
            completedAt: new Date().toISOString(),
            contextMode: resolved.contextMode,
            contextCollectedAt: resolved.snapshotCreatedAt,
            ...(responseCompacted ? { responseCompacted: true } : {})
          }
        };
      };

      const compactCodeIntelligence = (current, caps) => ({
        ...current,
        summary: {
          ...current.summary,
          responseCompacted: true
        },
        repositories: (current.repositories || []).slice(0, caps.repositories),
        pullRequests: (current.pullRequests || []).slice(0, caps.pullRequests),
        commits: (current.commits || []).slice(0, caps.commits),
        changedFiles: (current.changedFiles || []).slice(0, caps.changedFiles),
        sourceFiles: (current.sourceFiles || []).slice(0, caps.sourceFiles),
        symbols: (current.symbols || []).slice(0, caps.symbols),
        changedSymbols: (current.changedSymbols || []).slice(0, caps.changedSymbols),
        findings: (current.findings || []).slice(0, caps.findings),
        dependencies: (current.dependencies || []).slice(0, caps.dependencies),
        historicalChanges: (current.historicalChanges || []).slice(0, caps.historicalChanges),
        warnings: (current.warnings || []).slice(0, caps.warnings),
        missingInformation: (current.missingInformation || []).slice(0, caps.warnings),
        retrievalErrors: (current.retrievalErrors || []).slice(0, caps.warnings)
      });

      let result = buildResult(codeIntelligence);
      let responseBytes = Buffer.byteLength(JSON.stringify(result), 'utf8');

      // Instead of discarding an otherwise valid analysis when a large
      // repository exceeds the response budget, progressively trim list
      // sections (both payload views stay consistent) until it fits.
      if (responseBytes > maxResponseBytes) {
        const compactionLevels = [
          { repositories: 3, pullRequests: 3, commits: 10, changedFiles: 15, sourceFiles: 15, symbols: 20, changedSymbols: 20, findings: 10, dependencies: 10, historicalChanges: 3, warnings: 8 },
          { repositories: 2, pullRequests: 2, commits: 5, changedFiles: 8, sourceFiles: 8, symbols: 10, changedSymbols: 10, findings: 5, dependencies: 5, historicalChanges: 2, warnings: 5 },
          { repositories: 1, pullRequests: 1, commits: 3, changedFiles: 4, sourceFiles: 4, symbols: 5, changedSymbols: 5, findings: 3, dependencies: 3, historicalChanges: 1, warnings: 3 },
          { repositories: 1, pullRequests: 1, commits: 1, changedFiles: 2, sourceFiles: 2, symbols: 2, changedSymbols: 2, findings: 1, dependencies: 1, historicalChanges: 0, warnings: 1 }
        ];

        for (const caps of compactionLevels) {
          const candidate = buildResult(
            compactCodeIntelligence(codeIntelligence, caps),
            { responseCompacted: true }
          );
          const candidateBytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
          if (candidateBytes <= maxResponseBytes) {
            result = candidate;
            responseBytes = candidateBytes;
            break;
          }
        }
      }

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
