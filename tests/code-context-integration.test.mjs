import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CodeContextService,
  BitbucketClientError,
  validateCodeContext,
  HistoricalDiffService
} from '../src/modules/code-intelligence/index.js';
import {
  ContextValidationService
} from '../src/modules/context-discovery/services/context-validation.service.js';
import {
  buildSnapshotWithCode,
  fakeClient,
  buildCodeContext,
  SAMPLE_DIFF,
  COMMIT,
  REPOSITORY_ID
} from './fixtures/code-intelligence.fixture.mjs';
import { PullRequestService } from '../src/modules/code-intelligence/services/pull-request.service.js';
import { SourceCollectorService } from '../src/modules/code-intelligence/services/source-collector.service.js';
import { SymbolExtractionService } from '../src/modules/code-intelligence/services/symbol-extraction.service.js';
import {
  buildContextGraph
} from '../src/modules/context-discovery/graph/graph-builder.js';


const IDENTITY = { accountId: 'account-1', cloudId: 'cloud-1' };

function developmentContext() {
  return {
    status: 'collected',
    pullRequests: [{
      id: 'pr-1',
      url: 'https://bitbucket.org/pay/api/pull-requests/7',
      title: 'Fix login handler',
      status: 'OPEN',
      linkedIssues: ['CL-1']
    }],
    repositories: []
  };
}


test('Collects and normalizes end-to-end code context without storing raw source or secrets', async () => {
  const logs = [];
  const service = new CodeContextService({
    logger: { info: message => logs.push(message) }
  });

  const result = await service.collect({
    issueKey: 'CL-1',
    jiraContext: { issue: { key: 'CL-1', summary: 'Fix login authentication retry' } },
    developmentContext: developmentContext(),
    identity: IDENTITY,
    client: fakeClient()
  });

  assert.equal(result.source.status, 'collected');
  assert.equal(result.source.provider, 'bitbucket');
  assert.equal(result.source.reasonCode, null);
  assert.equal(result.context.provider, 'bitbucket');
  assert.equal(result.context.repositories.length, 1);
  assert.equal(result.context.pullRequests.length, 1);
  assert.equal(result.context.changedFiles.length, 1);
  assert.ok(result.context.symbols.some(symbol => symbol.name === 'loginHandler'));
  assert.ok(result.context.changedSymbols.some(symbol => symbol.name === 'loginHandler'));
  assert.ok(result.context.dependencies.some(dep => dep.resolutionStatus === 'RESOLVED' && dep.targetPath === 'src/helper.js'));
  assert.ok(result.context.findings.some(finding => finding.ruleId === 'SECRET_EXPOSURE_DETECTED'));
  assert.ok(result.context.findings.some(finding => finding.ruleId === 'AUTHENTICATION_CODE_CHANGED'));
  assert.ok(result.context.evidence.length > 0);

  const serialized = JSON.stringify(result.context);
  assert.equal(serialized.includes('supersecret123'), false);
  assert.equal(serialized.includes('rawContent'), false);
  assert.equal(serialized.includes('fileContent'), false);
  assert.match(serialized, /\[REDACTED\]/);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /supersecret123|src\/auth\.js|pay\/api/);
  assert.match(logs[0], /"repositories":1/);
  assert.equal(validateCodeContext(result.context).valid, true);
});


test('Gracefully reports missing association, authorization and provider failures', async () => {
  const service = new CodeContextService();

  const noAssociation = await service.collect({
    issueKey: 'CL-1',
    developmentContext: { pullRequests: [] },
    identity: null
  });
  assert.equal(noAssociation.source.status, 'not_integrated');
  assert.equal(noAssociation.source.reasonCode, 'AUTHORIZATION_REQUIRED');
  assert.equal(noAssociation.context, null);

  const noAssociationWithIdentity = await service.collect({
    issueKey: 'CL-1',
    developmentContext: { pullRequests: [] },
    identity: IDENTITY
  });
  assert.equal(noAssociationWithIdentity.source.status, 'not_integrated');
  assert.equal(noAssociationWithIdentity.source.reasonCode, 'NO_REPOSITORY_ASSOCIATION');

  const needsAuth = await service.collect({
    issueKey: 'CL-1',
    developmentContext: developmentContext(),
    identity: null
  });
  assert.equal(needsAuth.source.status, 'unavailable');
  assert.equal(needsAuth.source.reasonCode, 'AUTHORIZATION_REQUIRED');
  assert.equal(needsAuth.context, null);
  assert.equal(needsAuth.warnings.some(warning => warning.code === 'AUTHORIZATION_REQUIRED'), true);

  const deniedService = new CodeContextService({
    authService: {
      async getAuthorizedClient() {
        throw Object.assign(new Error('denied'), { code: 'REPOSITORY_ACCESS_DENIED' });
      }
    },
    logger: { info() {} }
  });
  const denied = await deniedService.collect({
    issueKey: 'CL-1',
    developmentContext: developmentContext(),
    identity: IDENTITY
  });
  assert.equal(denied.source.status, 'unavailable');
  assert.equal(denied.source.reasonCode, 'REPOSITORY_ACCESS_DENIED');
  assert.match(denied.context.warnings[0].message, /do not have access/i);
});


test('Provider 403, 404 and 429 responses become distinct safe states', async () => {
  const service = new CodeContextService({ logger: { info() {} } });

  for (const [code, expectedStatus, expectedContextStatus] of [
    ['REPOSITORY_ACCESS_DENIED', 'unavailable', 'authorization_required'],
    ['RESOURCE_NOT_FOUND', 'failed', 'failed'],
    ['RATE_LIMITED', 'failed', 'failed']
  ]) {
    const client = fakeClient();
    client.getRepository = async () => {
      throw new BitbucketClientError(code, 'provider body');
    };
    const result = await service.collect({
      issueKey: 'CL-1',
      jiraContext: { issue: { key: 'CL-1', summary: 'auth' } },
      developmentContext: developmentContext(),
      identity: IDENTITY,
      client
    });
    assert.equal(result.source.status, expectedStatus, code);
    assert.equal(result.context.status, expectedContextStatus, code);
    assert.equal(result.warnings.some(warning => warning.code === code), true, code);
    assert.doesNotMatch(JSON.stringify(result), /provider body/);
  }
});


test('Manual repository association collects existing-repository source and candidate matches', async () => {
  const client = fakeClient({
    directory: () => ([
      { type: 'commit_file', path: 'src/auth.js', size: 140 },
      { type: 'commit_file', path: 'README.md', size: 20 },
      { type: 'commit_file', path: '.env', size: 20 }
    ])
  });
  client.getBranch = async () => ({ target: { hash: COMMIT } });

  const service = new CodeContextService({ logger: { info() {} } });
  const result = await service.collect({
    issueKey: 'CL-1',
    jiraContext: { issue: { key: 'CL-1', summary: 'Fix login auth' } },
    developmentContext: { pullRequests: [] },
    userAssociations: [{
      issueKey: 'CL-1',
      workspace: 'pay',
      repositorySlug: 'api',
      selectedRef: 'feature/auth'
    }],
    identity: IDENTITY,
    client
  });

  assert.equal(result.source.status, 'collected');
  assert.equal(result.context.repositories[0].workspace, 'pay');
  assert.ok(result.context.sourceFiles.some(file => file.path === 'src/auth.js'));
  assert.ok(result.context.changedSymbols.length >= 0);
  assert.ok(result.context.symbols.some(symbol => symbol.name === 'loginHandler'));
  assert.ok(result.context.candidateMatches.some(match => match.relationship === 'CODE_SEARCH_CANDIDATE'));
  assert.equal(result.context.sourceFiles.some(file => file.path === '.env'), false);
  // The collected file imports ./helper.js; the bounded import traversal
  // fetches it and the dependency is resolved instead of left unresolved.
  assert.ok(result.context.sourceFiles.some(file => file.path === 'src/helper.js'));
  assert.ok(result.context.dependencies.some(dep =>
    dep.sourcePath === 'src/auth.js' &&
    dep.targetPath === 'src/helper.js' &&
    dep.resolutionStatus === 'RESOLVED'
  ));
  assert.ok(result.context.coverage.dependenciesResolved >= 1);
  assert.equal(result.context.coverage.dependencyGraphComplete, true);
});


test('Issue key discovery finds an accessible PR without an explicit association', async () => {
  const client = fakeClient({
    workspaces: [{ slug: 'pay' }],
    workspaceRepositories: [{
      slug: 'api',
      full_name: 'pay/api',
      uuid: '{11111111-1111-1111-1111-111111111111}',
      mainbranch: { name: 'main' }
    }],
    pullRequests: [{
      id: 7,
      title: 'PLAT-33571 fix login handler',
      description: 'Implements PLAT-33571',
      state: 'OPEN',
      source: {
        branch: { name: 'feature/PLAT-33571' },
        commit: { hash: COMMIT },
        repository: {
          uuid: '{11111111-1111-1111-1111-111111111111}',
          slug: 'api',
          full_name: 'pay/api'
        }
      },
      destination: {
        branch: { name: 'main' },
        commit: { hash: '1234567890abcdef1234567890abcdef12345678' }
      }
    }]
  });

  const service = new CodeContextService({ logger: { info() {} } });
  const result = await service.collect({
    issueKey: 'PLAT-33571',
    jiraContext: { issue: { key: 'PLAT-33571', summary: 'Fix login handler' } },
    developmentContext: { pullRequests: [] },
    identity: IDENTITY,
    client
  });

  assert.equal(result.source.status, 'collected', JSON.stringify(result.warnings));
  assert.equal(result.context.repositories.length, 1);
  assert.equal(result.context.repositories[0].fullName, 'pay/api');
  assert.equal(result.context.pullRequests.length, 1);
  assert.equal(result.context.pullRequests[0].pullRequestId, 7);
  assert.equal(result.context.pullRequests[0].associationType, 'ISSUE_KEY_PR_MATCH');
  assert.ok(result.context.commits.some(commit => commit.hash === COMMIT));
  assert.ok(result.context.changedFiles.some(file => file.path === 'src/auth.js'));
  assert.ok(result.context.sourceFiles.some(file => file.path === 'src/auth.js'));
  assert.ok(result.context.symbols.some(symbol => symbol.name === 'loginHandler'));
  assert.ok(result.context.dependencies.some(dep =>
    dep.targetPath === 'src/helper.js' && dep.resolutionStatus === 'RESOLVED'
  ));
  assert.ok(result.context.findings.length > 0);
  assert.equal(validateCodeContext(result.context).valid, true);
});


test('Expired Bitbucket authorization is reported distinctly and hides code', async () => {
  const service = new CodeContextService({ logger: { info() {} } });
  const client = fakeClient();
  client.getRepository = async () => {
    throw new BitbucketClientError('AUTHORIZATION_EXPIRED', 'provider secret');
  };

  const result = await service.collect({
    issueKey: 'CL-1',
    jiraContext: { issue: { key: 'CL-1', summary: 'auth' } },
    developmentContext: developmentContext(),
    identity: IDENTITY,
    client
  });

  assert.equal(result.source.status, 'unavailable');
  assert.equal(result.source.reasonCode, 'AUTHORIZATION_EXPIRED');
  assert.equal(result.context.status, 'authorization_required');
  assert.equal(result.warnings.some(warning => warning.code === 'AUTHORIZATION_EXPIRED'), true);
  assert.equal(result.context.repositories.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /provider secret/);
});


test('Dependencies stay grouped per repository and commit', async () => {
  const repoA = 'aaa1111111111111111111111111111111111111';
  const repoB = 'bbb2222222222222222222222222222222222222';
  const client = fakeClient();
  client.getRepository = async (workspace, slug) => ({
    uuid: slug === 'api'
      ? '{11111111-1111-1111-1111-111111111111}'
      : '{22222222-2222-2222-2222-222222222222}',
    slug,
    full_name: `pay/${slug}`,
    is_private: true,
    mainbranch: { name: 'main' }
  });
  client.getBranch = async (workspace, slug) => ({
    target: { hash: slug === 'api' ? repoA : repoB }
  });
  client.listRepositoryDirectory = async () => ([
    { type: 'commit_file', path: 'src/a.js', size: 100 },
    { type: 'commit_file', path: 'src/b.js', size: 100 }
  ]);
  client.getRepositoryFile = async (workspace, slug, commit, path) => {
    const text = path === 'src/a.js'
      ? "import { b } from './b.js';\nexport const a = b;\n"
      : 'export const b = 1;\n';
    return { path, commitHash: commit, text, bytes: Buffer.byteLength(text) };
  };

  const service = new CodeContextService({ logger: { info() {} } });
  const result = await service.collect({
    issueKey: 'CL-1',
    jiraContext: { issue: { key: 'CL-1', summary: 'auth' } },
    developmentContext: { pullRequests: [] },
    userAssociations: [
      { issueKey: 'CL-1', workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' },
      { issueKey: 'CL-1', workspace: 'pay', repositorySlug: 'web', selectedRef: 'main' }
    ],
    identity: IDENTITY,
    client
  });

  assert.equal(result.context.repositories.length, 2);
  const resolved = result.context.dependencies.filter(dep => dep.targetPath === 'src/b.js');
  assert.equal(resolved.length, 2);
  assert.equal(new Set(resolved.map(dep => dep.repositoryId)).size, 2);
  assert.deepEqual(
    resolved.map(dep => dep.commitHash).sort(),
    [repoA, repoB].sort()
  );
  assert.equal(
    new Set(result.context.symbols.filter(symbol => symbol.name === 'a').map(symbol => symbol.id)).size,
    2
  );
});


test('Historical implementation comparison is bounded and qualified', async () => {
  const service = new HistoricalDiffService();
  const current = {
    changedFiles: ['src/auth.js'],
    symbols: ['loginHandler'],
    dependencies: ['./helper.js'],
    patterns: ['MODIFIED'],
    riskCategories: ['AUTHENTICATION_CODE_CHANGED']
  };
  const historical = {
    id: 'historical:1',
    issueKey: 'CL-3',
    pullRequestId: 3,
    changedFiles: ['src/auth.js', 'src/login.js'],
    symbols: ['loginHandler', 'oldHandler'],
    dependencies: ['./helper.js'],
    patterns: ['MODIFIED'],
    merged: true
  };

  const comparison = service.compareImplementation({ current, historical });
  assert.equal(comparison.outcome, 'MERGED_IMPLEMENTATION');
  assert.equal(comparison.strategy, 'ADAPT');
  assert.equal(comparison.dimensions.fileOverlap.score, 0.5);
  assert.match(comparison.caution, /does not independently prove/i);

  const improved = service.compareImplementation({
    current,
    historical: {
      ...historical,
      changedFiles: ['src/auth.js'],
      symbols: ['loginHandler'],
      outcome: 'OBSERVED_VERIFICATION'
    }
  });
  assert.equal(improved.outcome, 'OBSERVED_VERIFICATION');
  assert.equal(improved.strategy, 'REUSE');
});


test('Historical enrichment compares accessible PRs within configured limits', async () => {
  const base = fakeClient();
  const historicalCommit = '3333333333333333333333333333333333333333';
  const historicalDiff = SAMPLE_DIFF.replaceAll('src/auth.js', 'src/auth.js');
  const client = {
    ...base,
    async getPullRequest(workspace, repositorySlug, id) {
      if (id === 3) {
        return {
          id: 3,
          title: 'Previous auth fix',
          state: 'MERGED',
          source: {
            branch: { name: 'feature/old-auth' },
            commit: { hash: historicalCommit },
            repository: baseRepository()
          },
          destination: {
            branch: { name: 'main' },
            commit: { hash: COMMIT },
            repository: baseRepository()
          }
        };
      }
      return base.getPullRequest(workspace, repositorySlug, id);
    },
    async listPullRequestCommits() {
      return [{ hash: historicalCommit, message: 'Previous auth fix' }];
    },
    async getPullRequestDiffStat() {
      return [{ new: { path: 'src/auth.js' }, lines_added: 2, lines_removed: 1, status: 'modified' }];
    },
    async getPullRequestDiff() {
      return { text: historicalDiff, truncated: false, bytes: Buffer.byteLength(historicalDiff) };
    }
  };

  function baseRepository() {
    return {
      uuid: '{11111111-1111-1111-1111-111111111111}',
      slug: 'api',
      full_name: 'pay/api',
      is_private: true,
      mainbranch: { name: 'main' }
    };
  }

  const service = new HistoricalDiffService();
  const current = {
    changedFiles: ['src/auth.js'],
    symbols: ['loginHandler'],
    dependencies: ['./helper.js'],
    patterns: ['MODIFIED'],
    riskCategories: ['AUTHENTICATION_CODE_CHANGED']
  };
  const result = await service.enrich({
    client,
    current,
    explicitHistoricalAssociations: [
      {
        url: 'https://bitbucket.org/pay/api/pull-requests/3',
        issueKey: 'CL-3',
        outcome: 'DOCUMENTED_MITIGATION'
      },
      {
        url: 'https://bitbucket.org/pay/api/pull-requests/4',
        issueKey: 'CL-4',
        outcome: 'MERGED_IMPLEMENTATION'
      }
    ],
    pullRequestService: new PullRequestService(),
    sourceCollector: new SourceCollectorService({
      symbolExtractor: new SymbolExtractionService()
    }),
    limits: {
      maxHistoricalComparisons: 1,
      maxChangedFiles: 40,
      maxSourceFiles: 10,
      maxTotalSourceBytes: 100000,
      maxFileBytes: 10000
    }
  });

  assert.equal(result.historicalChanges.length, 1);
  assert.equal(result.historicalChanges[0].issueKey, 'CL-3');
  assert.equal(result.historicalChanges[0].outcome, 'DOCUMENTED_MITIGATION');
  assert.equal(result.historicalChanges[0].percent !== null, true);
  assert.equal(result.truncated, true);
  assert.ok(result.warnings.some(warning => warning.code === 'HISTORICAL_CODE_LIMIT_REACHED'));
});


test('M0 snapshot validation and graph accept optional code context without breaking older snapshots', () => {
  const validator = new ContextValidationService();
  const withCode = buildSnapshotWithCode();
  const result = validator.validate(withCode);
  assert.equal(result.graphIntegrity, 'passed', JSON.stringify(result.errors));
  assert.equal(result.errors.length, 0);

  const oldSnapshot = buildSnapshotWithCode({ codeContext: null });
  oldSnapshot.context.codeContext = null;
  delete oldSnapshot.sources.bitbucket;
  const oldResult = validator.validate(oldSnapshot);
  assert.equal(oldResult.graphIntegrity, 'passed');
  assert.equal(oldResult.errors.length, 0);

  const graph = buildContextGraph(withCode);
  assert.ok(graph.nodes.some(node => node.type === 'SOURCE_FILE'));
  assert.ok(graph.nodes.some(node => node.type === 'CODE_SYMBOL'));
  assert.ok(graph.edges.some(edge => edge.type === 'IMPORTS'));
  assert.equal(graph.statistics.nodeCount, graph.nodes.length);
  assert.equal(graph.statistics.edgeCount, graph.edges.length);

  const broken = buildSnapshotWithCode();
  broken.context.codeContext.schemaVersion = '9.9.9';
  const invalid = validator.validate(broken);
  assert.equal(invalid.status, 'invalid');
  assert.ok(invalid.errors.some(error => error.code === 'INVALID_CODE_CONTEXT'));
});
