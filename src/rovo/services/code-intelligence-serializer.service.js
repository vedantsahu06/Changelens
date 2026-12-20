/**
 * Bounded, redacted Rovo serialization for Bitbucket Code Intelligence.
 *
 * Raw source files and diff lines are intentionally excluded from Rovo
 * responses: only repository/file/symbol metadata, deterministic findings,
 * coverage and interpretation guidance are sent. All strings are passed
 * through secret-pattern redaction as defense in depth.
 */

import { redactSecrets } from '../../modules/code-intelligence/utils/secret-redaction.js';
import { isTestPath } from '../../modules/code-intelligence/utils/path-validation.js';


const LIMITS = Object.freeze({
  repositories: 5,
  pullRequests: 5,
  commits: 20,
  changedFiles: 30,
  sourceFiles: 30,
  symbols: 40,
  changedSymbols: 40,
  findings: 20,
  dependencies: 20,
  historicalChanges: 5,
  warnings: 15,
  text: 500
});


function clean(value, limit = LIMITS.text) {
  if (typeof value !== 'string') return value ?? null;
  const redacted = redactSecrets(value).text;
  return redacted.length > limit
    ? `${redacted.slice(0, limit - 1)}...`
    : redacted;
}


function safeBitbucketUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      ['bitbucket.org', 'www.bitbucket.org'].includes(url.hostname) &&
      !url.username &&
      !url.password
    ) {
      return url.toString();
    }
  } catch {
    // Invalid URLs are omitted.
  }
  return null;
}


function list(value, limit) {
  return Array.isArray(value) ? value.slice(0, limit) : [];
}


const OUTCOME_WORDING = Object.freeze({
  OBSERVED_VERIFICATION: 'Observed verification evidence',
  DOCUMENTED_MITIGATION: 'Documented mitigation',
  MERGED_IMPLEMENTATION: 'Merged implementation only (not proof of success)',
  UNKNOWN_EFFECTIVENESS: 'Effectiveness unknown'
});

const STRATEGY_WORDING = Object.freeze({
  REUSE: 'Reuse as a starting point',
  ADAPT: 'Adapt the historical approach',
  REFERENCE: 'Reference only',
  GENERATE: 'No close historical match; design a new approach'
});

const CONFIDENCE_WORDING = Object.freeze({
  HIGH: 'High confidence',
  MEDIUM: 'Medium confidence',
  LOW: 'Low confidence'
});


export const CODE_INTERPRETATION = Object.freeze([
  'Code Intelligence is read-only: it never modifies Bitbucket, executes repository source, or sends source code to external AI providers.',
  'Code findings are deterministic heuristic risks, not proof of a defect or security vulnerability.',
  'A merged historical pull request does not prove the underlying problem was fixed.',
  'Missing test coverage evidence in the bounded collected files does not prove tests are absent.',
  'Local dependency impact only covers the bounded collected subgraph; dynamic and unresolved imports are explicit gaps.',
  'If the code context is partial or unavailable, state the limitation instead of assuming code is safe.'
]);


export function serializeCodeIntelligenceForRovo(codeContext, { compact = false } = {}) {

  if (!codeContext || typeof codeContext !== 'object') return null;

  const coverage = codeContext.coverage || {};
  const changedFiles = list(codeContext.changedFiles, LIMITS.changedFiles);
  const findings = list(codeContext.findings, compact ? 8 : LIMITS.findings);
  const warningRecords = list(codeContext.warnings, LIMITS.warnings).map(warning => ({
    code: clean(warning.code, 80),
    message: clean(warning.message || warning.code || 'Code collection warning.', 300)
  }));

  return {
    provider: 'bitbucket',
    readOnly: true,
    status: clean(codeContext.status || 'not-collected', 60),
    retrievedAt: codeContext.retrievedAt || null,
    summary: {
      repositories: (codeContext.repositories || []).length,
      pullRequests: (codeContext.pullRequests || []).length,
      commits: (codeContext.commits || []).length,
      changedFiles: (codeContext.changedFiles || []).length,
      sourceFiles: (codeContext.sourceFiles || []).length,
      symbolsExtracted: coverage.symbolsExtracted || (codeContext.symbols || []).length,
      changedSymbols: (codeContext.changedSymbols || []).length,
      findings: (codeContext.findings || []).length,
      dependenciesResolved: coverage.dependenciesResolved || 0,
      dependencyGraphComplete: coverage.dependencyGraphComplete === true,
      truncated: coverage.truncated === true
    },
    repositories: list(codeContext.repositories, LIMITS.repositories).map(repo => ({
      id: clean(repo.id, 200),
      uuid: clean(repo.uuid, 100),
      name: clean(repo.fullName || `${repo.workspace}/${repo.repositorySlug}`, 200),
      workspace: clean(repo.workspace, 100),
      repository: clean(repo.repositorySlug, 100),
      fullName: clean(repo.fullName, 200),
      private: repo.isPrivate ?? null,
      mainBranch: clean(repo.mainBranch, 120),
      defaultCommit: repo.defaultCommitHash || null,
      metadataStatus: clean(repo.metadataStatus, 60)
    })),
    pullRequests: list(codeContext.pullRequests, LIMITS.pullRequests).map(pr => ({
      id: clean(pr.id, 200),
      number: pr.pullRequestId ?? null,
      title: clean(pr.title, 200),
      state: clean(pr.state || pr.status, 40),
      url: safeBitbucketUrl(pr.url),
      workspace: clean(pr.workspace, 100),
      repository: clean(pr.repositorySlug, 100),
      sourceBranch: clean(pr.sourceBranch, 150),
      destinationBranch: clean(pr.destinationBranch, 150),
      sourceCommit: pr.sourceCommit || null,
      destinationCommit: pr.destinationCommit || null,
      mergeCommit: pr.mergeCommit || null,
      linkedIssues: Array.isArray(pr.linkedIssues) ? pr.linkedIssues.slice(0, 10) : [],
      associationType: clean(pr.associationType, 80),
      fork: Boolean(pr.fork)
    })),
    commits: list(codeContext.commits, LIMITS.commits).map(commit => ({
      hash: commit.hash || null,
      message: clean(commit.message, 300),
      date: commit.date || null,
      author: clean(commit.author, 150),
      repositoryId: clean(commit.repositoryId, 200),
      pullRequestId: commit.pullRequestId || null,
      associationType: clean(commit.associationType, 80)
    })),
    changedFiles: changedFiles.map(file => ({
      path: clean(file.path || file.newPath || file.oldPath, 300),
      changeType: file.changeType || 'UNKNOWN',
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
      language: file.language || 'unknown',
      test: typeof file.testFile === 'boolean' ? file.testFile : isTestPath(file.path),
      truncated: Boolean(file.truncated)
    })),
    sourceFiles: list(codeContext.sourceFiles, LIMITS.sourceFiles).map(file => ({
      path: clean(file.path, 300),
      repositoryId: clean(file.repositoryId, 200),
      commitHash: file.commitHash || null,
      language: file.language || 'unknown',
      bytes: file.bytes ?? null,
      test: Boolean(file.testFile ?? isTestPath(file.path)),
      origin: clean(file.origin, 80)
    })),
    symbols: list(codeContext.symbols, LIMITS.symbols).map(symbol => ({
      name: clean(symbol.name, 150),
      kind: symbol.kind || 'UNKNOWN',
      filePath: clean(symbol.filePath, 300),
      repositoryId: clean(symbol.repositoryId, 200),
      commitHash: symbol.commitHash || null,
      startLine: symbol.startLine ?? null,
      endLine: symbol.endLine ?? null,
      exported: Boolean(symbol.exported),
      apiHandler: Boolean(symbol.apiHandler),
      language: symbol.language || 'unknown'
    })),
    changedSymbols: list(codeContext.changedSymbols, LIMITS.changedSymbols).map(symbol => ({
      name: clean(symbol.name, 150),
      kind: symbol.kind || 'UNKNOWN',
      filePath: clean(symbol.filePath, 300),
      changeType: symbol.changeType || null,
      exported: Boolean(symbol.exported),
      lines: symbol.changedLineRanges || []
    })),
    findings: findings.map(finding => ({
      id: clean(finding.id, 200),
      ruleId: clean(finding.ruleId, 120),
      title: clean(finding.title, 200),
      severity: clean(finding.severity, 30),
      confidence: CONFIDENCE_WORDING[finding.confidence] || clean(finding.confidence, 40) || 'Unknown',
      description: clean(finding.description, 400),
      recommendation: clean(finding.recommendation, 400),
      repositoryId: clean(finding.repositoryId, 200),
      commitHash: finding.commitHash || null,
      filePath: clean(finding.filePath, 300),
      limitation: clean((finding.limitations || [])[0], 300)
    })),
    dependencies: list(codeContext.dependencies, LIMITS.dependencies).map(dep => ({
      sourcePath: clean(dep.sourcePath, 300),
      target: clean(dep.targetPath || dep.packageName || dep.target, 200),
      packageName: clean(dep.packageName, 200),
      repositoryId: clean(dep.repositoryId, 200),
      commitHash: dep.commitHash || null,
      type: dep.resolutionStatus || 'UNKNOWN',
      importKind: dep.importKind || 'IMPORT',
      depth: dep.depth ?? null
    })),
    historicalChanges: list(codeContext.historicalChanges, LIMITS.historicalChanges).map(change => ({
      issueKey: clean(change.issueKey, 60),
      pullRequestNumber: change.pullRequestId ?? null,
      similarityPercent: change.percent ?? null,
      outcome: OUTCOME_WORDING[change.outcome] || 'Effectiveness unknown',
      strategy: STRATEGY_WORDING[change.strategy] || 'Reference only',
      caution: clean(change.caution, 300)
    })),
    coverage: {
      repositoriesDiscovered: coverage.repositoriesDiscovered ?? 0,
      repositoriesAuthorized: coverage.repositoriesAuthorized ?? 0,
      filesDiscovered: coverage.filesDiscovered ?? 0,
      filesAnalyzed: coverage.filesAnalyzed ?? 0,
      filesSkipped: coverage.filesSkipped ?? 0,
      sourceBytesRetrieved: coverage.sourceBytesRetrieved ?? 0,
      apiRequests: coverage.apiRequests ?? 0,
      dependencyGraphComplete: coverage.dependencyGraphComplete === true,
      truncated: coverage.truncated === true
    },
    warnings: warningRecords,
    missingInformation: warningRecords,
    retrievalErrors: warningRecords.filter(warning =>
      /(?:FAILED|UNAVAILABLE|DENIED|EXPIRED|NOT_FOUND|RATE_LIMITED|BUDGET_EXHAUSTED|TIMEOUT|UNEXPECTED_CONTENT_TYPE|INVALID_PROVIDER_RESPONSE|RESPONSE_TOO_LARGE|UNSAFE_|READ_ONLY_VIOLATION)/.test(warning.code || '')
    ),
    interpretation: CODE_INTERPRETATION
  };
}
