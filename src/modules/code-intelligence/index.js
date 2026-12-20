/**
 * Public surface for the M0 Code Intelligence subsystem.
 */

export * from './config/code-intelligence.config.js';
export * from './contracts/code-context.contract.js';
export { BitbucketClient, BitbucketClientError, BitbucketWriteOperationError } from './clients/bitbucket.client.js';
export { BitbucketAuthService, BitbucketAuthError, BITBUCKET_PROVIDER_KEY, BITBUCKET_REMOTE_KEY } from './services/bitbucket-auth.service.js';
export { RepositoryResolutionService, parseBitbucketPullRequestUrl, normalizeUserRepositoryAssociation } from './services/repository-resolution.service.js';
export { PullRequestService, normalizeRepositoryRecord } from './services/pull-request.service.js';
export { IssueEvidenceDiscoveryService, matchesIssueKey } from './services/issue-evidence-discovery.service.js';
export { SourceCollectorService } from './services/source-collector.service.js';
export { parseUnifiedDiff } from './services/diff-parser.service.js';
export { SymbolExtractionService } from './services/symbol-extraction.service.js';
export { DependencyAnalysisService } from './services/dependency-analysis.service.js';
export { HistoricalDiffService } from './services/historical-diff.service.js';
export { CodeRiskService } from './services/code-risk.service.js';
export { EvidenceBuilderService } from './services/evidence-builder.service.js';
export { CodeGraphOverlayService, buildCodeGraphEntities } from './services/graph-overlay.service.js';
export { CodeContextService } from './services/code-context.service.js';
export { RepositoryAssociationRepository } from './repositories/repository-association.repository.js';
export { RequestBudget, RequestBudgetExceededError } from './utils/request-budget.js';
export { redactSecrets, containsPotentialSecret } from './utils/secret-redaction.js';
export * from './utils/path-validation.js';
