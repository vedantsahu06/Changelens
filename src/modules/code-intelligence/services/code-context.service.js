/**
 * Bitbucket Code Intelligence orchestrator (subsystem of M0).
 *
 * Coordinates repository resolution, read-only Bitbucket collection, bounded
 * source retrieval, AST symbols, dependency graph, code risks, historical
 * comparisons and evidence normalization. It never throws into M0: failures
 * degrade to explicit partial/unavailable results with safe warning codes.
 */

import {
  CODE_INTELLIGENCE_LIMITS,
  CODE_CONTEXT_SCHEMA_VERSION
} from '../config/code-intelligence.config.js';
import {
  createEmptyCodeContext,
  normalizeCodeContext
} from '../contracts/code-context.contract.js';
import { BitbucketAuthService } from './bitbucket-auth.service.js';
import { BitbucketClientError } from '../clients/bitbucket.client.js';
import { RepositoryResolutionService } from './repository-resolution.service.js';
import { PullRequestService } from './pull-request.service.js';
import { IssueEvidenceDiscoveryService } from './issue-evidence-discovery.service.js';
import { SourceCollectorService } from './source-collector.service.js';
import { SymbolExtractionService } from './symbol-extraction.service.js';
import { DependencyAnalysisService } from './dependency-analysis.service.js';
import { CodeRiskService } from './code-risk.service.js';
import { HistoricalDiffService } from './historical-diff.service.js';
import { EvidenceBuilderService } from './evidence-builder.service.js';
import {
  isApiRoutePath,
  isConfigPath,
  isManifestPath,
  isMigrationOrSchemaPath,
  isSupportedSourcePath,
  isTestPath,
  languageForPath
} from '../utils/path-validation.js';
import { redactSecrets } from '../utils/secret-redaction.js';


function issueTerms(jiraContext) {
  const issue = jiraContext?.issue || {};
  const text = [
    issue.summary,
    ...(issue.labels || []),
    ...((issue.components || []).map(component => component?.name || component))
  ].join(' ');

  const words = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length >= 3)
    .filter(word => !['the', 'and', 'for', 'with', 'from', 'this', 'that', 'change', 'issue', 'payment', 'checkout'].includes(word) || ['payment', 'checkout'].includes(word));

  return [...new Set(words)].slice(0, 20);
}


function boundStoredDiffs(changedFiles, maxBytes) {

  let remaining = Math.max(0, Number(maxBytes) || 0);
  let truncated = false;

  const files = (changedFiles || []).map(file => {
    const redactedFile = {
      ...file,
      hunks: [],
      truncated: Boolean(file.truncated)
    };

    let fileTruncated = false;

    for (const hunk of file.hunks || []) {
      const changes = [];

      for (const change of hunk.changes || []) {
        const redacted = redactSecrets(change.content || '').text;
        if (remaining <= 0) {
          fileTruncated = true;
          truncated = true;
          break;
        }
        const rawBytes = Buffer.from(redacted, 'utf8');
        let content = redacted;
        if (rawBytes.length > remaining) {
          content = rawBytes.subarray(0, remaining).toString('utf8');
          fileTruncated = true;
          truncated = true;
        }
        remaining -= Math.min(rawBytes.length, remaining);
        changes.push({
          ...change,
          content
        });
        if (fileTruncated && remaining <= 0) break;
      }

      if (changes.length > 0) {
        redactedFile.hunks.push({
          ...hunk,
          changes,
          truncated: fileTruncated
        });
      }

      if (remaining <= 0) {
        fileTruncated = true;
        truncated = true;
        break;
      }
    }

    if (fileTruncated) redactedFile.truncated = true;
    return redactedFile;
  });

  return { files, truncated };
}


function sourceWarning(code, message) {
  return { source: 'bitbucket', code, message };
}


const CLIENT_ERROR_MESSAGES = Object.freeze({
  AUTHORIZATION_EXPIRED: 'Bitbucket authorization is required or has expired.',
  REPOSITORY_ACCESS_DENIED: 'You do not have access to the requested Bitbucket repository.',
  RESOURCE_NOT_FOUND: 'A Bitbucket repository, branch, pull request or file was not found.',
  RATE_LIMITED: 'Bitbucket rate limit exceeded; try again later.',
  REQUEST_BUDGET_EXHAUSTED: 'The bounded Bitbucket request budget was exhausted.',
  PROVIDER_TIMEOUT: 'Bitbucket did not respond within the configured timeout.',
  PROVIDER_UNAVAILABLE: 'Bitbucket is temporarily unavailable.',
 READ_ONLY_VIOLATION: 'Bitbucket integration is read-only; the request was refused.',
  UNSAFE_URL: 'Bitbucket returned an unsafe URL that was refused.',
  UNSAFE_REDIRECT: 'Bitbucket returned an unsafe redirect that was refused.',
  UNSAFE_PAGINATION_URL: 'Bitbucket returned an unsafe pagination URL that was refused.',
  RESPONSE_TOO_LARGE: 'A Bitbucket response exceeded the configured size limit.',
  UNEXPECTED_CONTENT_TYPE: 'Bitbucket returned an unexpected content type.',
  INVALID_PROVIDER_RESPONSE: 'Bitbucket returned a response ChangeLens could not read.'
});


function clientErrorMessage(code) {
  return CLIENT_ERROR_MESSAGES[code] || 'Bitbucket request could not be completed.';
}


function failureContext(status, warning) {
  return normalizeCodeContext({
    ...createEmptyCodeContext(),
    status,
    warnings: [warning]
  });
}


export class CodeContextService {

  constructor({
    authService = null,
    repositoryResolutionService = new RepositoryResolutionService(),
    pullRequestService = null,
    issueDiscoveryService = null,
    sourceCollector = null,
    symbolExtractor = null,
    dependencyAnalysisService = new DependencyAnalysisService(),
    riskService = new CodeRiskService(),
    historicalDiffService = new HistoricalDiffService(),
    evidenceBuilder = new EvidenceBuilderService(),
    limits = {},
    logger = console
  } = {}) {

    this.authService = authService;
    this.repositoryResolutionService = repositoryResolutionService;
    this.symbolExtractor = symbolExtractor || new SymbolExtractionService();
    this.pullRequestService = pullRequestService || new PullRequestService();
    this.issueDiscoveryService = issueDiscoveryService || new IssueEvidenceDiscoveryService({
      limits
    });
    this.sourceCollector = sourceCollector || new SourceCollectorService({
      symbolExtractor: this.symbolExtractor,
      limits
    });
    this.dependencyAnalysisService = dependencyAnalysisService;
    this.riskService = riskService;
    this.historicalDiffService = historicalDiffService;
    this.evidenceBuilder = evidenceBuilder;
    this.limits = { ...CODE_INTELLIGENCE_LIMITS, ...limits };
    this.logger = logger;
  }


  async collect({
    issueKey = null,
    jiraContext = null,
    developmentContext = null,
    historicalKnowledge = null,
    identity = null,
    userAssociations = [],
    historicalPullRequests = [],
    client = null,
    limits = {}
  } = {}) {

    const effectiveLimits = { ...this.limits, ...limits };
    const resolved = this.repositoryResolutionService.resolve({
      developmentContext,
      userAssociations,
      issueKey: issueKey || jiraContext?.issue?.key
    });

    const canAttemptDiscovery = Boolean(identity) && Boolean(client || this.authService);

    // When there is no explicit association, only report "no association"
    // when discovery cannot run (no trusted identity or no authorized client
    // capability). Otherwise the authorized client first searches accessible
    // repositories for the issue key.
    if (resolved.associations.length === 0 && !canAttemptDiscovery) {
      const reasonCode = identity ? 'NO_REPOSITORY_ASSOCIATION' : 'AUTHORIZATION_REQUIRED';
      return {
        context: null,
        source: {
          status: 'not_integrated',
          retrievedAt: null,
          provider: 'bitbucket',
          reasonCode
        },
        warnings: []
      };
    }

    if (!client && !identity) {
      return {
        context: null,
        source: {
          status: 'unavailable',
          retrievedAt: new Date().toISOString(),
          provider: 'bitbucket',
          reasonCode: 'AUTHORIZATION_REQUIRED'
        },
        warnings: [
          sourceWarning(
            'AUTHORIZATION_REQUIRED',
            'Connect Bitbucket in the panel to inspect repository code.'
          )
        ]
      };
    }

    let bitbucketClient = client;

    if (!bitbucketClient) {
      if (!this.authService) {
        return {
          context: null,
          source: {
            status: 'unavailable',
            retrievedAt: new Date().toISOString(),
            provider: 'bitbucket',
            reasonCode: 'AUTHORIZATION_UNAVAILABLE'
          },
          warnings: [
            sourceWarning(
              'AUTHORIZATION_UNAVAILABLE',
              'Bitbucket authorization is not configured.'
            )
          ]
        };
      }

      try {
        bitbucketClient = await this.authService.getAuthorizedClient(identity, {
          limits: effectiveLimits
        });
      } catch (error) {
        const code = error?.code || 'AUTHORIZATION_REQUIRED';
        return {
          context: failureContext('authorization_required', sourceWarning(
            code,
            code === 'REPOSITORY_ACCESS_DENIED'
              ? 'You do not have access to the requested Bitbucket repository.'
              : 'Connect Bitbucket in the panel to inspect repository code.'
          )),
          source: {
            status: 'unavailable',
            retrievedAt: new Date().toISOString(),
            provider: 'bitbucket',
            reasonCode: code
          },
          warnings: [
            sourceWarning(
              code,
              code === 'REPOSITORY_ACCESS_DENIED'
                ? 'You do not have access to the requested Bitbucket repository.'
                : 'Connect Bitbucket in the panel to inspect repository code.'
            )
          ]
        };
      }
    }

    const warnings = [...resolved.warnings];
    const sourceWarnings = [];
    const repositories = new Map();
    const pullRequests = [];
    const commits = [];
    const changedFiles = [];
    const manualRequests = [];

    const pushWarning = (warning, snapshotWarning = true) => {
      warnings.push(warning);
      if (snapshotWarning) {
        sourceWarnings.push(sourceWarning(warning.code, warning.message));
      }
    };

    const effectiveIssueKey = issueKey || jiraContext?.issue?.key || null;
    let discoveryAssociations = [];
    let discoveryCommitMatches = [];
    let discoveredRepositoryCount = 0;

    // Search Bitbucket PR titles/descriptions/branches, branch names and
    // commit messages for the issue key using the same user-authorized client.
    // Discovery warnings are recorded; terminal auth/rate-limit failures stay
    // explicit instead of producing an empty "no association" result.
    if (
      effectiveIssueKey &&
      bitbucketClient &&
      typeof bitbucketClient.listPullRequests === 'function' &&
      this.issueDiscoveryService?.discover
    ) {
      try {
        const discovery = await this.issueDiscoveryService.discover({
          client: bitbucketClient,
          issueKey: effectiveIssueKey,
          associations: resolved.associations,
          limits: effectiveLimits
        });
        for (const warning of discovery.warnings || []) {
          pushWarning(warning);
        }
        discoveryAssociations = discovery.prAssociations || [];
        discoveryCommitMatches = discovery.commitMatches || [];
        discoveredRepositoryCount = Array.isArray(discovery.discoveredRepositories)
          ? discovery.discoveredRepositories.length
          : 0;
      } catch (error) {
        const code = error?.code || 'REPOSITORY_DISCOVERY_FAILED';
        pushWarning({
          code,
          message: error instanceof BitbucketClientError
            ? clientErrorMessage(code)
            : 'Bitbucket repository discovery could not be completed.'
        });
      }
    }

    const combinedAssociations = [...resolved.associations];
    const knownPullRequests = new Set(
      combinedAssociations
        .filter(item => item.workspace && item.repositorySlug && item.pullRequestId)
        .map(item => `${String(item.workspace).toLowerCase()}/${String(item.repositorySlug).toLowerCase()}/${Number(item.pullRequestId)}`)
    );
    for (const association of discoveryAssociations) {
      const key = `${String(association.workspace).toLowerCase()}/${String(association.repositorySlug).toLowerCase()}/${Number(association.pullRequestId)}`;
      if (knownPullRequests.has(key)) continue;
      knownPullRequests.add(key);
      combinedAssociations.push(association);
    }

    if (combinedAssociations.length === 0) {
      const benignCodes = new Set([
        'INVALID_REPOSITORY_ASSOCIATION',
        'REPOSITORY_ASSOCIATION_ISSUE_MISMATCH',
        'DISCOVERY_RESULTS_TRUNCATED'
      ]);
      const discoveryFailure = warnings.find(warning => !benignCodes.has(warning.code));

      if (!discoveryFailure) {
        return {
          context: null,
          source: {
            status: 'not_integrated',
            retrievedAt: null,
            provider: 'bitbucket',
            reasonCode: 'NO_REPOSITORY_ASSOCIATION'
          },
          warnings: warnings.map(warning => sourceWarning(warning.code, warning.message))
        };
      }

      const authorizationFailure = ['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED']
        .includes(discoveryFailure.code);
      const sourceStatus = authorizationFailure ? 'unavailable' : 'failed';
      const snapshotWarning = sourceWarning(discoveryFailure.code, discoveryFailure.message);
      return {
        context: failureContext(
          authorizationFailure ? 'authorization_required' : 'failed',
          snapshotWarning
        ),
        source: {
          status: sourceStatus,
          retrievedAt: new Date().toISOString(),
          provider: 'bitbucket',
          reasonCode: discoveryFailure.code
        },
        warnings: [snapshotWarning]
      };
    }

    const selectable = combinedAssociations.slice(0, effectiveLimits.maxRepositories);

    if (combinedAssociations.length > selectable.length) {
      pushWarning({
        code: 'REPOSITORY_LIMIT_REACHED',
        message: `Only the first ${effectiveLimits.maxRepositories} repository association(s) were analysed.`
      });
    }

    for (const association of selectable) {

      if (
        ['EXPLICIT_PR_LINK', 'ISSUE_KEY_PR_MATCH'].includes(association.associationType) &&
        pullRequests.length >= effectiveLimits.maxPullRequests
      ) {
        pushWarning({
          code: 'PULL_REQUEST_LIMIT_REACHED',
          message: `Only the first ${effectiveLimits.maxPullRequests} linked pull request(s) were analysed.`
        });
        continue;
      }

      if (association.associationType === 'USER_CONFIGURED') {
        try {
          const resolvedRepo = await this.pullRequestService.resolveUserRepositoryAssociation(association, {
            client: bitbucketClient
          });

          if ([...repositories.values()].some(repo =>
            repo.workspace === resolvedRepo.repository.workspace &&
            repo.repositorySlug === resolvedRepo.repository.repositorySlug
          )) {
            pushWarning({
              code: 'DUPLICATE_REPOSITORY_ASSOCIATION',
              message: 'A repository association duplicates an already selected repository.'
            }, false);
            continue;
          }

          repositories.set(resolvedRepo.repository.id, resolvedRepo.repository);
          commits.push({
            repositoryId: resolvedRepo.repository.id,
            hash: resolvedRepo.commitHash,
            pullRequestId: null,
            message: null,
            associationType: 'USER_CONFIGURED',
            selectedRef: resolvedRepo.selectedRef
          });
          manualRequests.push(resolvedRepo);
        } catch (error) {
          const code = error?.code || 'REPOSITORY_ASSOCIATION_FAILED';
          pushWarning({
            code,
            message: code === 'RESOURCE_NOT_FOUND'
              ? 'The associated Bitbucket repository or branch could not be found.'
              : 'The associated Bitbucket repository could not be accessed.'
          });
        }
        continue;
      }

      try {
        const result = await this.pullRequestService.collectBitbucketPullRequest(association, {
          limits: effectiveLimits,
          client: bitbucketClient
        });

        for (const repository of result.repositories) {
          if (!repositories.has(repository.id)) repositories.set(repository.id, repository);
        }

        if (!pullRequests.some(item => item.id === result.pullRequest.id)) {
          pullRequests.push(result.pullRequest);
        }

        for (const commit of result.commits) {
          commits.push({
            ...commit,
            repositoryId: result.pullRequest.sourceRepositoryId,
            pullRequestId: result.pullRequest.id
          });
        }

        changedFiles.push(...result.changedFiles);

        for (const warning of result.warnings) pushWarning(warning);
      } catch (error) {
        if (error instanceof BitbucketClientError) {
          pushWarning({
            code: error.code,
            message: clientErrorMessage(error.code)
          });
          if ([
            'AUTHORIZATION_EXPIRED',
            'RATE_LIMITED',
            'REQUEST_BUDGET_EXHAUSTED',
            'PROVIDER_TIMEOUT'
          ].includes(error.code)) {
            break;
          }
          continue;
        }
        pushWarning({
          code: error?.code || 'BITBUCKET_COLLECTION_FAILED',
          message: 'Bitbucket repository metadata could not be collected.'
        });
      }
    }

    // Commit/branch matches found by issue-key search are collected as
    // immutable source snapshots at the matched commit.
    for (const match of discoveryCommitMatches) {
      try {
        const resolvedRepo = await this.pullRequestService.resolveUserRepositoryAssociation(match, {
          client: bitbucketClient
        });
        const duplicate = manualRequests.some(item =>
          item.repository.id === resolvedRepo.repository.id &&
          item.commitHash === resolvedRepo.commitHash
        );
        if (duplicate) continue;

        if (!repositories.has(resolvedRepo.repository.id)) {
          repositories.set(resolvedRepo.repository.id, resolvedRepo.repository);
        }
        commits.push({
          repositoryId: resolvedRepo.repository.id,
          hash: resolvedRepo.commitHash,
          pullRequestId: null,
          message: match.message || null,
          author: match.author || null,
          date: match.date || null,
          associationType: match.associationType,
          matchedIn: match.matchedIn || null,
          selectedRef: resolvedRepo.selectedRef
        });
        manualRequests.push({
          ...resolvedRepo,
          associationType: match.associationType
        });
      } catch (error) {
        const code = error?.code || 'REPOSITORY_ASSOCIATION_FAILED';
        pushWarning({
          code,
          message: code === 'RESOURCE_NOT_FOUND'
            ? 'A Bitbucket branch or commit matching the issue key could not be found.'
            : 'A Bitbucket branch or commit matching the issue key could not be accessed.'
        });
      }
    }

    const repositoryList = [...repositories.values()].slice(0, effectiveLimits.maxRepositories);
    const repositoriesById = new Map(repositoryList.map(repo => [repo.id, repo]));

    const effectiveChangedFiles = changedFiles.filter(file => repositoriesById.has(file.repositoryId));
    const effectivePullRequests = pullRequests.filter(pr => repositoriesById.has(pr.repositoryId));

    const collectedSources = new Map();
    let totalSourceBytes = 0;
    let filesSkipped = 0;
    let truncated = false;
    const skipped = [];
    const candidateMatches = [];
    const issueTermsList = issueTerms(jiraContext);

    if (effectiveChangedFiles.length > 0) {
      try {
        const sourceResult = await this.sourceCollector.collectPullRequestSources({
          client: bitbucketClient,
          repositoriesById,
          changedFiles: effectiveChangedFiles,
          maxDepth: effectiveLimits.maxDependencyDepth,
          maxFiles: effectiveLimits.maxSourceFiles,
          maxTotalBytes: effectiveLimits.maxTotalSourceBytes,
          maxFileBytes: effectiveLimits.maxFileBytes
        });

        for (const file of sourceResult.files || []) {
          collectedSources.set(`${file.repositoryId}|${file.path}`, file);
          totalSourceBytes += file.bytes || 0;
        }
        filesSkipped += sourceResult.skipped?.length || 0;
        skipped.push(...(sourceResult.skipped || []));
        truncated = truncated || Boolean(sourceResult.truncated);
        for (const warning of sourceResult.warnings || []) pushWarning(warning);
        if (sourceResult.terminalError) {
          pushWarning({
            code: sourceResult.terminalError.code || 'SOURCE_COLLECTION_FAILED',
            message: 'Source-code retrieval stopped before all selected files were collected.'
          });
        }
      } catch (error) {
        pushWarning({
          code: error?.code || 'SOURCE_COLLECTION_FAILED',
          message: 'Source-code retrieval could not be completed.'
        });
      }
    }

    for (const manual of manualRequests) {
      if (!repositoriesById.has(manual.repository.id)) continue;
      try {
        const existing = await this.sourceCollector.collectExistingRepositorySources({
          client: bitbucketClient,
          repository: manual.repository,
          commitHash: manual.commitHash,
          issueTerms: issueTermsList,
          maxFiles: Math.min(16, effectiveLimits.maxSourceFiles),
          maxFileBytes: effectiveLimits.maxFileBytes,
          maxDepth: effectiveLimits.maxDependencyDepth,
          maxTotalBytes: effectiveLimits.maxTotalSourceBytes
        });

        for (const file of existing.files || []) {
          collectedSources.set(`${file.repositoryId}|${file.path}`, file);
          totalSourceBytes += file.bytes || 0;
        }
        filesSkipped += existing.skipped?.length || 0;
        skipped.push(...(existing.skipped || []));
        truncated = truncated || Boolean(existing.truncated);
        for (const warning of existing.warnings || []) pushWarning(warning);
        for (const match of existing.candidateMatches || []) {
          candidateMatches.push({
            ...match,
            issueKey: manual.associationType ? issueKey : issueKey,
            associationType: 'CODE_SEARCH_CANDIDATE'
          });
        }
        if (existing.terminalError) {
          pushWarning({
            code: existing.terminalError.code || 'REPOSITORY_INSPECTION_FAILED',
            message: 'Existing repository code could not be fully inspected.'
          });
        }
      } catch (error) {
        pushWarning({
          code: error?.code || 'REPOSITORY_INSPECTION_FAILED',
          message: 'Existing repository code could not be fully inspected.'
        });
      }
    }

    // Extract symbols/imports for every retrieved source file. This is kept
    // in memory for dependency/risk analysis and stripped from snapshots.
    const analysesByKey = new Map();
    const sourceFilesForRisk = [];

    for (const file of collectedSources.values()) {
      const analysis = this.symbolExtractor.extractFile({
        repositoryId: file.repositoryId,
        commitHash: file.commitHash,
        filePath: file.path,
        source: file.content,
        language: file.language || languageForPath(file.path)
      });
      analysesByKey.set(`${file.repositoryId}|${file.path}`, analysis);
      if (file.origin === 'EXISTING_REPOSITORY') {
        sourceFilesForRisk.push(file);
      }
    }

    const symbols = [];
    for (const analysis of analysesByKey.values()) {
      symbols.push(...(analysis.symbols || []));
    }

    const changedSymbols = [];
    for (const fileDiff of effectiveChangedFiles) {
      const fileSymbols = symbols.filter(symbol =>
        symbol.repositoryId === fileDiff.repositoryId &&
        symbol.filePath === fileDiff.path
      );
      const mapped = this.symbolExtractor.mapChangedSymbols({
        symbols: fileSymbols,
        fileDiff: {
          ...fileDiff,
          newPath: fileDiff.path,
          oldPath: fileDiff.oldPath || fileDiff.path
        },
        repositoryId: fileDiff.repositoryId,
        commitHash: fileDiff.commitHash
      });
      changedSymbols.push(...mapped);
    }

    // Group analyses by repository/commit for dependency and risk analysis.
    const groups = new Map();
    const ensureGroup = (repositoryId, commitHash) => {
      const key = `${repositoryId}|${commitHash || ''}`;
      if (!groups.has(key)) {
        groups.set(key, {
          repositoryId,
          commitHash: commitHash || null,
          analyses: {},
          changedFiles: [],
          symbols: [],
          changedSymbols: [],
          knownPaths: new Set()
        });
      }
      return groups.get(key);
    };

    for (const repository of repositoryList) {
      ensureGroup(repository.id, repository.defaultCommitHash || null);
    }

    for (const file of collectedSources.values()) {
      const group = ensureGroup(file.repositoryId, file.commitHash);
      const analysis = analysesByKey.get(`${file.repositoryId}|${file.path}`);
      group.analyses[file.path] = analysis;
      group.knownPaths.add(file.path);
    }

    for (const file of effectiveChangedFiles) {
      const group = ensureGroup(file.repositoryId, file.commitHash);
      group.changedFiles.push(file);
      group.knownPaths.add(file.path);
    }

    for (const symbol of symbols) {
      const group = ensureGroup(symbol.repositoryId, symbol.commitHash);
      group.symbols.push(symbol);
    }

    for (const symbol of changedSymbols) {
      const group = ensureGroup(symbol.repositoryId, symbol.commitHash);
      group.changedSymbols.push(symbol);
    }

    const dependencies = [];
    const cycles = [];
    const findings = [];
    let dependencyGraphComplete = true;

    for (const group of groups.values()) {
      const dependencyResult = this.dependencyAnalysisService.analyze({
        repositoryId: group.repositoryId,
        commitHash: group.commitHash,
        fileAnalyses: group.analyses,
        knownPaths: group.knownPaths,
        maxDepth: effectiveLimits.maxDependencyDepth
      });

      dependencies.push(...dependencyResult.dependencies);
      if (!dependencyResult.coverage.dependencyGraphComplete) dependencyGraphComplete = false;

      const groupCycles = dependencyResult.cycles.map(cycle => ({
        ...cycle,
        repositoryId: group.repositoryId,
        commitHash: group.commitHash
      }));
      cycles.push(...groupCycles);

      const groupSourceFiles = [...collectedSources.values()].filter(file =>
        file.repositoryId === group.repositoryId &&
        (file.commitHash === group.commitHash || !group.commitHash)
      );

      const groupFindings = this.riskService.analyze({
        repositoryId: group.repositoryId,
        commitHash: group.commitHash,
        changedFiles: group.changedFiles,
        sourceFiles: groupSourceFiles,
        analyses: group.analyses,
        symbols: group.symbols,
        changedSymbols: group.changedSymbols,
        dependencies: dependencyResult.dependencies,
        cycles: groupCycles,
        historicalChanges: []
      });

      findings.push(...groupFindings);
    }

    // Historical implementation comparison (bounded; requires historical
    // candidates with Bitbucket PR links or explicit test/demo associations).
    let historicalChanges = [];
    try {
      const currentSummary = {
        changedFiles: effectiveChangedFiles.map(file => file.path),
        symbols: symbols.map(symbol => symbol.name),
        dependencies: dependencies.map(dep => dep.packageName || dep.targetPath || dep.target).filter(Boolean),
        patterns: effectiveChangedFiles.map(file => file.changeType),
        riskCategories: findings.map(finding => finding.category)
      };

      if (historicalKnowledge?.candidates?.length > 0 || historicalPullRequests?.length > 0) {
        const historicalResult = await this.historicalDiffService.enrich({
          client: bitbucketClient,
          current: currentSummary,
          historicalCandidates: historicalKnowledge?.candidates || [],
          explicitHistoricalAssociations: historicalPullRequests || [],
          pullRequestService: this.pullRequestService,
          sourceCollector: this.sourceCollector,
          limits: effectiveLimits,
          repositoriesById
        });
        historicalChanges = historicalResult.historicalChanges || [];
        truncated = truncated || Boolean(historicalResult.truncated);
        for (const warning of historicalResult.warnings || []) pushWarning(warning);
      }
    } catch (error) {
      pushWarning({
        code: error?.code || 'HISTORICAL_CODE_ENRICHMENT_FAILED',
        message: 'Historical code comparison could not be completed.'
      });
    }

    // Refresh finding evidence references and build minimal evidence.
    const evidence = this.evidenceBuilder.build({
      repositories: repositoryList,
      pullRequests: effectivePullRequests,
      changedFiles: effectiveChangedFiles,
      symbols,
      dependencies,
      changedSymbols,
      findings,
      historicalChanges
    });

    const boundedDiffs = boundStoredDiffs(effectiveChangedFiles, effectiveLimits.maxStoredDiffBytes);
    if (boundedDiffs.truncated) truncated = true;

    const storedSourceFiles = [...collectedSources.values()].map(file => ({
      path: file.path,
      repositoryId: file.repositoryId,
      commitHash: file.commitHash,
      language: file.language,
      bytes: file.bytes,
      testFile: isTestPath(file.path),
      origin: file.origin
    }));

    const repositoryRecords = repositoryList.map(repo => ({
      ...repo,
      defaultCommitHash: repo.defaultCommitHash ||
        commits.find(commit => commit.repositoryId === repo.id)?.hash ||
        effectivePullRequests.find(pr => pr.repositoryId === repo.id || pr.sourceRepositoryId === repo.id)?.sourceCommit ||
        null
    }));

    const authorizationFailure = warnings.some(warning =>
      ['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED'].includes(warning.code)
    );

    const failed = repositoryList.length === 0;
    const status = failed
      ? authorizationFailure ? 'authorization_required' : 'failed'
      : (warnings.length > 0 || truncated || filesSkipped > 0) ? 'partial' : 'collected';

    const warningRecords = warnings.map(warning => ({
      code: warning.code,
      message: redactSecrets(String(warning.message || 'Bitbucket code intelligence warning.')).text
    }));

    const codeContext = normalizeCodeContext({
      schemaVersion: CODE_CONTEXT_SCHEMA_VERSION,
      provider: 'bitbucket',
      status,
      repositories: repositoryRecords,
      pullRequests: effectivePullRequests,
      commits,
      changedFiles: boundedDiffs.files,
      sourceFiles: storedSourceFiles,
      symbols,
      changedSymbols,
      dependencies,
      historicalChanges,
      findings,
      evidence,
      candidateMatches,
      coverage: {
        repositoriesDiscovered: combinedAssociations.length + discoveredRepositoryCount,
        repositoriesAuthorized: repositoryList.length,
        filesDiscovered: effectiveChangedFiles.length + storedSourceFiles.length,
        filesAnalyzed: analysesByKey.size,
        filesSkipped,
        symbolsExtracted: symbols.length,
        dependenciesResolved: dependencies.filter(dep => dep.resolutionStatus === 'RESOLVED').length,
        apiRequests: bitbucketClient?.budget?.used ?? 0,
        sourceBytesRetrieved: totalSourceBytes,
        dependencyGraphComplete,
        truncated
      },
      warnings: warningRecords,
      retrievedAt: new Date().toISOString()
    });

    const sourceStatus = failed
      ? authorizationFailure ? 'unavailable' : 'failed'
      : status === 'collected' ? 'collected' : 'partial';

    const snapshotWarnings = [];
    for (const warning of warningRecords) {
      if (!snapshotWarnings.some(item => item.code === warning.code && item.message === warning.message)) {
        snapshotWarnings.push(sourceWarning(warning.code, warning.message));
      }
    }

    // Sanitized structured log: counts and codes only - never source content,
    // repository titles, URLs, or credentials.
    this.logger?.info?.(JSON.stringify({
      component: 'BitbucketCodeIntelligence',
      operation: 'collect',
      status: sourceStatus,
      repositories: repositoryList.length,
      pullRequests: effectivePullRequests.length,
      filesCollected: storedSourceFiles.length,
      filesSkipped,
      findings: findings.length,
      apiRequests: codeContext.coverage.apiRequests,
      warningCodes: [...new Set(warningRecords.map(item => item.code))]
    }));

    return {
      context: codeContext,
      source: {
        status: sourceStatus,
        retrievedAt: codeContext.retrievedAt,
        provider: 'bitbucket',
        reasonCode: authorizationFailure && failed
          ? warnings.find(warning => ['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED'].includes(warning.code))?.code
          : null
      },
      warnings: snapshotWarnings
    };
  }
}

export {
  issueTerms,
  boundStoredDiffs
};
