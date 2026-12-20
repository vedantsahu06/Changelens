/**
 * Deterministic fixtures for Bitbucket Code Intelligence tests.
 */

import { buildFixtureSnapshot } from './blast-radius.fixture.mjs';
import { buildCodeGraphEntities } from '../../src/modules/code-intelligence/services/graph-overlay.service.js';


export const REPOSITORY_ID = 'repo-pay-api';
export const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12';

export const SAMPLE_DIFF = `diff --git a/src/auth.js b/src/auth.js
index 1111111..2222222 100644
--- a/src/auth.js
+++ b/src/auth.js
@@ -1,2 +1,5 @@
 import { helper } from './helper.js';
-export function oldHandler() { return 1; }
+export function loginHandler(password) {
+  const secret = "supersecret123";
+  return helper(password);
+}
`;

export const SAMPLE_FILES = {
  'src/auth.js': `import { helper } from './helper.js';\nexport function loginHandler(password) {\n  const secret = "supersecret123";\n  return helper(password);\n}\n`,
  'src/helper.js': `export function helper(x) { return x; }\n`,
  'tests/auth.test.js': `import { loginHandler } from '../src/auth.js';\nloginHandler('x');\n`
};


export function buildCodeContext(overrides = {}) {
  const repoId = overrides.repositoryId || REPOSITORY_ID;
  const commitHash = overrides.commitHash || COMMIT;
  const filePath = overrides.filePath || 'src/auth.js';
  const findings = overrides.findings || [
    {
      id: 'code-risk:authentication_code_changed:auth',
      category: 'AUTHENTICATION_CODE_CHANGED',
      ruleId: 'AUTHENTICATION_CODE_CHANGED',
      severity: 'HIGH',
      confidence: 'MEDIUM',
      title: 'Authentication or authorization code changed',
      description: 'Authentication-related symbols changed.',
      recommendation: 'Request a security review and test negative paths.',
      evidenceIds: [`evidence:code:file:auth`],
      repositoryId: repoId,
      commitHash,
      filePath,
      basis: 'deterministic-code-analysis',
      limitations: ['Detection relies on path/symbol names.']
    },
    {
      id: 'code-risk:secret_exposure_detected:auth',
      category: 'SECRET_EXPOSURE_DETECTED',
      ruleId: 'SECRET_EXPOSURE_DETECTED',
      severity: 'CRITICAL',
      confidence: 'MEDIUM',
      title: 'Potential secret material in changed code',
      description: 'Potential credential material detected; values were redacted.',
      recommendation: 'Remove the credential and rotate it.',
      evidenceIds: [`evidence:code:file:auth`],
      repositoryId: repoId,
      commitHash,
      filePath,
      basis: 'deterministic-code-analysis',
      limitations: ['Heuristic secret pattern detection.']
    }
  ];

  const context = {
    schemaVersion: '1.0.0',
    provider: 'bitbucket',
    status: 'collected',
    repositories: [{
      id: repoId,
      provider: 'bitbucket',
      uuid: '{11111111-1111-1111-1111-111111111111}',
      workspace: 'pay',
      repositorySlug: 'api',
      slug: 'api',
      name: 'api',
      fullName: 'pay/api',
      isPrivate: true,
      mainBranch: 'main',
      defaultCommitHash: commitHash,
      metadataStatus: 'collected'
    }],
    pullRequests: [{
      id: 'bitbucket:pay/api:7',
      provider: 'bitbucket',
      repositoryId: repoId,
      sourceRepositoryId: repoId,
      workspace: 'pay',
      repositorySlug: 'api',
      pullRequestId: 7,
      title: 'Fix login handler',
      state: 'OPEN',
      status: 'OPEN',
      url: 'https://bitbucket.org/pay/api/pull-requests/7',
      sourceBranch: 'feature/auth',
      destinationBranch: 'main',
      sourceCommit: commitHash,
      destinationCommit: '1234567890abcdef1234567890abcdef12345678',
      fork: false,
      linkedIssues: ['CL-1'],
      associationType: 'EXPLICIT_PR_LINK'
    }],
    commits: [{
      repositoryId: repoId,
      hash: commitHash,
      pullRequestId: 'bitbucket:pay/api:7',
      message: 'Fix login handler'
    }],
    changedFiles: [{
      id: 'file:auth',
      repositoryId: repoId,
      commitHash,
      pullRequestId: 'bitbucket:pay/api:7',
      path: filePath,
      oldPath: filePath,
      changeType: 'MODIFIED',
      additions: 4,
      deletions: 1,
      binary: false,
      language: 'javascript',
      testFile: false,
      hunks: [{
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 5,
        section: null,
        changes: [
          { type: 'CONTEXT', oldLine: 1, newLine: 1, content: "import { helper } from './helper.js';" },
          { type: 'DELETED', oldLine: 2, newLine: null, content: 'export function oldHandler() { return 1; }' },
          { type: 'ADDED', oldLine: null, newLine: 2, content: 'export function loginHandler(password) {' },
          { type: 'ADDED', oldLine: null, newLine: 3, content: '  const secret = "[REDACTED]";' },
          { type: 'ADDED', oldLine: null, newLine: 4, content: '  return helper(password);' },
          { type: 'ADDED', oldLine: null, newLine: 5, content: '}' }
        ]
      }],
      truncated: false
    }],
    sourceFiles: [
      { path: filePath, repositoryId: repoId, commitHash, language: 'javascript', bytes: 140, testFile: false, origin: 'CHANGED' },
      { path: 'src/helper.js', repositoryId: repoId, commitHash, language: 'javascript', bytes: 43, testFile: false, origin: 'IMPORTED_MODULE' }
    ],
    symbols: [
      {
        id: 'symbol:login',
        repositoryId: repoId,
        commitHash,
        filePath,
        name: 'loginHandler',
        kind: 'FUNCTION',
        startLine: 2,
        endLine: 5,
        exported: true,
        extractionMethod: 'AST',
        language: 'javascript',
        apiHandler: true,
        serviceDeclaration: false
      },
      {
        id: 'symbol:helper',
        repositoryId: repoId,
        commitHash,
        filePath: 'src/helper.js',
        name: 'helper',
        kind: 'FUNCTION',
        startLine: 1,
        endLine: 1,
        exported: true,
        extractionMethod: 'AST',
        language: 'javascript',
        apiHandler: false,
        serviceDeclaration: false
      }
    ],
    changedSymbols: [{
      symbolId: 'symbol:login',
      repositoryId: repoId,
      commitHash,
      filePath,
      name: 'loginHandler',
      kind: 'FUNCTION',
      exported: true,
      apiHandler: true,
      changeType: 'MODIFIED',
      changedLineRanges: [{ start: 2, end: 5 }],
      evidenceIds: ['evidence:code:file:auth', 'evidence:code:symbol:login']
    }],
    dependencies: [{
      id: 'dependency:auth-helper',
      repositoryId: repoId,
      commitHash,
      sourcePath: filePath,
      sourceFileId: 'file:auth',
      targetPath: 'src/helper.js',
      targetFileId: 'file:helper',
      target: 'src/helper.js',
      packageName: null,
      type: 'IMPORTS',
      importKind: 'IMPORT',
      resolutionStatus: 'RESOLVED',
      depth: 1,
      maxDepth: 2,
      evidence: { filePath, line: 1, commitHash, specifier: './helper.js' },
      evidenceId: 'evidence:code:dependency:auth-helper'
    }],
    historicalChanges: [{
      id: 'historical:prior-pr',
      issueKey: 'CL-3',
      pullRequestId: 3,
      repositoryId: repoId,
      commitHash: '1111111111111111111111111111111111111111',
      outcome: 'MERGED_IMPLEMENTATION',
      strategy: 'ADAPT',
      score: 0.72,
      percent: 72,
      caution: 'A merged pull request does not independently prove resolution.',
      dimensions: {},
      missingDimensions: [],
      changedFiles: ['src/auth.js'],
      symbols: ['loginHandler'],
      dependencies: ['./helper.js']
    }],
    findings,
    evidence: [
      { id: 'evidence:code:repository:' + repoId, source: 'bitbucket', kind: 'repository', reference: 'pay/api', description: 'Repository pay/api' },
      { id: 'evidence:code:file:auth', source: 'bitbucket', kind: 'changed-file', reference: `${repoId}:${commitHash}:${filePath}`, filePath, description: 'Modified src/auth.js' },
      { id: 'evidence:code:symbol:login', source: 'bitbucket', kind: 'code-symbol', reference: 'loginHandler', filePath, description: 'FUNCTION loginHandler' },
      { id: 'evidence:code:finding:code-risk:authentication_code_changed:auth', source: 'bitbucket', kind: 'code-finding', reference: 'code-risk:authentication_code_changed:auth' }
    ],
    candidateMatches: [],
    coverage: {
      repositoriesDiscovered: 1,
      repositoriesAuthorized: 1,
      filesDiscovered: 3,
      filesAnalyzed: 2,
      filesSkipped: 0,
      symbolsExtracted: 2,
      dependenciesResolved: 1,
      apiRequests: 7,
      sourceBytesRetrieved: 183,
      dependencyGraphComplete: true,
      truncated: false
    },
    warnings: [],
    retrievedAt: '2026-12-19T00:00:00.000Z',
    ...overrides
  };

  if (overrides.findings === undefined) context.findings = findings;
  return context;
}


export function buildSnapshotWithCode({
  codeContext = buildCodeContext(),
  sourceStatus = 'collected',
  ...overrides
} = {}) {
  return buildFixtureSnapshot(raw => {
    raw.context.codeContext = codeContext || null;
    raw.sources.bitbucket = codeContext
      ? {
          status: sourceStatus,
          retrievedAt: codeContext.retrievedAt,
          provider: 'bitbucket',
          reasonCode: null
        }
      : {
          status: 'not_integrated',
          retrievedAt: null,
          provider: 'bitbucket',
          reasonCode: 'NOT_CONFIGURED'
        };
    raw.context.developmentContext.pullRequests[0].url =
      'https://bitbucket.org/pay/api/pull-requests/7';
    raw.validation = {
      ...(raw.validation || {}),
      status: raw.validation?.status || 'valid',
      graphIntegrity: raw.validation?.graphIntegrity || 'passed'
    };
    Object.assign(raw, overrides);
  });
}


export function fakeClient({
  files = SAMPLE_FILES,
  diff = SAMPLE_DIFF,
  repository = null,
  pullRequest = null,
  diffStat = null,
  commits = null,
  directory = null,
  user = null,
  workspaces = [],
  workspaceRepositories = [],
  pullRequests = [],
  branches = [],
  searchCommits = [],
  paginationComplete = true
} = {}) {

  const calls = [];
  const defaultRepository = {
    uuid: '{11111111-1111-1111-1111-111111111111}',
    slug: 'api',
    name: 'api',
    full_name: 'pay/api',
    is_private: true,
    mainbranch: { name: 'main' }
  };
  const defaultPr = {
    id: 7,
    title: 'Fix login handler',
    state: 'OPEN',
    source: {
      branch: { name: 'feature/auth' },
      commit: { hash: COMMIT },
      repository: defaultRepository
    },
    destination: {
      branch: { name: 'main' },
      commit: { hash: '1234567890abcdef1234567890abcdef12345678' },
      repository: defaultRepository
    },
    links: { html: { href: 'https://bitbucket.org/pay/api/pull-requests/7' } }
  };

  const client = {
    calls,
    budget: { used: 7, max: 70 },
    lastPaginationComplete: paginationComplete,
    async getCurrentUser() {
      calls.push(['getCurrentUser']);
      const value = typeof user === 'function' ? user() : user;
      if (value instanceof Error) throw value;
      return value || { account_id: 'bb-account-1', display_name: 'Dana' };
    },
    async listUserWorkspaces() {
      calls.push(['listUserWorkspaces']);
      const value = typeof workspaces === 'function' ? workspaces() : workspaces;
      if (value instanceof Error) throw value;
      return value || [];
    },
    async listWorkspaceRepositories(workspaceSlug) {
      calls.push(['listWorkspaceRepositories', workspaceSlug]);
      const value = typeof workspaceRepositories === 'function'
        ? workspaceRepositories(workspaceSlug)
        : workspaceRepositories;
      if (value instanceof Error) throw value;
      return value || [];
    },
    async listPullRequests(workspaceSlug, repositorySlug, options = {}) {
      calls.push(['listPullRequests', workspaceSlug, repositorySlug, options]);
      const value = typeof pullRequests === 'function'
        ? pullRequests(workspaceSlug, repositorySlug, options)
        : pullRequests;
      if (value instanceof Error) throw value;
      return value || [];
    },
    async listBranches(workspaceSlug, repositorySlug, options = {}) {
      calls.push(['listBranches', workspaceSlug, repositorySlug, options]);
      const value = typeof branches === 'function'
        ? branches(workspaceSlug, repositorySlug, options)
        : branches;
      if (value instanceof Error) throw value;
      return value || [];
    },
    async listCommits(workspaceSlug, repositorySlug, options = {}) {
      calls.push(['listCommits', workspaceSlug, repositorySlug, options]);
      const value = typeof searchCommits === 'function'
        ? searchCommits(workspaceSlug, repositorySlug, options)
        : searchCommits;
      if (value instanceof Error) throw value;
      return value || [];
    },
    async getRepository(workspace, repositorySlug) {
      calls.push(['getRepository', workspace, repositorySlug]);
      const value = typeof repository === 'function' ? repository(workspace, repositorySlug) : repository;
      if (value instanceof Error) throw value;
      return value || defaultRepository;
    },
    async getPullRequest(workspace, repositorySlug, id) {
      calls.push(['getPullRequest', workspace, repositorySlug, id]);
      const value = typeof pullRequest === 'function' ? pullRequest(workspace, repositorySlug, id) : pullRequest;
      if (value instanceof Error) throw value;
      return value || defaultPr;
    },
    async listPullRequestCommits() {
      calls.push(['listPullRequestCommits']);
      return commits || [{ hash: COMMIT, message: 'Fix login handler', date: '2026-01-01T00:00:00Z', author: { raw: 'Dev' } }];
    },
    async getPullRequestDiffStat() {
      calls.push(['getPullRequestDiffStat']);
      return diffStat || [{ new: { path: 'src/auth.js' }, lines_added: 4, lines_removed: 1, status: 'modified' }];
    },
    async getPullRequestDiff() {
      calls.push(['getPullRequestDiff']);
      return { text: diff, truncated: false, bytes: Buffer.byteLength(diff) };
    },
    async getRepositoryFile(workspace, repositorySlug, commitHash, path) {
      calls.push(['getRepositoryFile', path]);
      const content = files[path];
      if (content === undefined || content instanceof Error) {
        const error = content instanceof Error ? content : new Error('Not found');
        if (!error.code) error.code = 'RESOURCE_NOT_FOUND';
        throw error;
      }
      return {
        path,
        commitHash,
        text: content,
        bytes: Buffer.byteLength(content),
        contentType: 'text/plain'
      };
    },
    async listRepositoryDirectory(workspace, repositorySlug, commitHash, directoryPath = '') {
      calls.push(['listRepositoryDirectory', directoryPath]);
      const value = typeof directory === 'function' ? directory(directoryPath) : directory;
      return value || [];
    }
  };

  return client;
}


export function codeGraphFor(codeContext = buildCodeContext()) {
  return buildCodeGraphEntities(codeContext);
}
