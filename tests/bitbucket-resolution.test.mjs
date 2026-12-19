import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseBitbucketPullRequestUrl,
  RepositoryResolutionService,
  normalizeUserRepositoryAssociation
} from '../src/modules/code-intelligence/services/repository-resolution.service.js';
import {
  PullRequestService
} from '../src/modules/code-intelligence/services/pull-request.service.js';
import {
  fakeClient,
  COMMIT
} from './fixtures/code-intelligence.fixture.mjs';


test('Parses only strict Bitbucket Cloud pull request URLs', () => {
  assert.deepEqual(
    parseBitbucketPullRequestUrl('https://bitbucket.org/pay/api/pull-requests/7'),
    { provider: 'bitbucket', workspace: 'pay', repositorySlug: 'api', pullRequestId: 7 }
  );
  assert.deepEqual(
    parseBitbucketPullRequestUrl('https://www.bitbucket.org/pay/api/pull-requests/7/overview'),
    { provider: 'bitbucket', workspace: 'pay', repositorySlug: 'api', pullRequestId: 7 }
  );

  for (const url of [
    'http://bitbucket.org/pay/api/pull-requests/7',
    'https://github.com/pay/api/pull/7',
    'https://bitbucket.org.evil.example/pay/api/pull-requests/7',
    'https://user:pass@bitbucket.org/pay/api/pull-requests/7',
    'https://bitbucket.org:444/pay/api/pull-requests/7',
    'https://bitbucket.org/pay/api/pull-requests/0',
    'https://bitbucket.org/pay/api/pull-requests/7/files',
    'https://bitbucket.org/../api/pull-requests/7',
    'https://bitbucket.org/pay/%2e%2e/pull-requests/7',
    'https://bitbucket.org/pay/api/pull-requests/7#diff',
    '',
    null
  ]) {
    assert.equal(parseBitbucketPullRequestUrl(url), null, String(url));
  }
});


test('Resolution ignores non-Bitbucket PR links and deduplicates associations', () => {
  const service = new RepositoryResolutionService();
  const result = service.resolve({
    issueKey: 'CL-1',
    developmentContext: {
      pullRequests: [
        {
          id: 'pr-bb',
          url: 'https://bitbucket.org/pay/api/pull-requests/7',
          title: 'Bitbucket PR',
          linkedIssues: ['CL-1']
        },
        {
          id: 'pr-gh',
          url: 'https://github.com/pay/api/pull/4',
          linkedIssues: ['CL-1']
        },
        {
          id: 'pr-bb-dup',
          url: 'https://bitbucket.org/pay/api/pull-requests/7',
          linkedIssues: ['CL-2']
        }
      ]
    },
    userAssociations: [
      { workspace: 'pay', repositorySlug: 'api', selectedRef: 'main', issueKey: 'CL-1' },
      { workspace: 'PAY', repositorySlug: 'API', selectedRef: 'dev', issueKey: 'CL-1' },
      { workspace: 'other', repositorySlug: 'repo', selectedRef: 'main', issueKey: 'CL-2' },
      { workspace: '../evil', repositorySlug: 'repo', selectedRef: 'main', issueKey: 'CL-1' }
    ]
  });

  assert.equal(result.associations.length, 2);
  const pr = result.associations.find(item => item.associationType === 'EXPLICIT_PR_LINK');
  assert.deepEqual(pr.linkedIssues.sort(), ['CL-1', 'CL-2']);
  assert.equal(pr.sourcePullRequestId, 'pr-bb');

  const manual = result.associations.find(item => item.associationType === 'USER_CONFIGURED');
  assert.equal(manual.workspace, 'pay');
  assert.equal(manual.repositorySlug, 'api');

  assert.equal(result.ignored.some(item => item.id === 'pr-gh'), true);
  assert.equal(result.warnings.some(item => item.code === 'REPOSITORY_ASSOCIATION_ISSUE_MISMATCH'), true);
  assert.equal(result.warnings.some(item => item.code === 'INVALID_REPOSITORY_ASSOCIATION'), true);
});


test('User repository associations require a safe ref and valid coordinates', () => {
  assert.deepEqual(
    normalizeUserRepositoryAssociation({
      issueKey: 'cl-1',
      workspace: 'pay',
      repositorySlug: 'api',
      selectedRef: 'feature/auth'
    }),
    {
      issueKey: 'CL-1',
      repositoryUuid: null,
      workspace: 'pay',
      repositorySlug: 'api',
      selectedRef: 'feature/auth',
      associationType: 'USER_CONFIGURED'
    }
  );

  for (const input of [
    { issueKey: 'CL-1', workspace: 'pay', repositorySlug: 'api' },
    { issueKey: 'CL-1', workspace: 'pay', repositorySlug: 'api', selectedRef: '../main' },
    { issueKey: 'CL-1', workspace: 'pay', repositorySlug: '../api', selectedRef: 'main' },
    { issueKey: 'bad', workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }
  ]) {
    assert.equal(normalizeUserRepositoryAssociation(input), null);
  }
});


test('Collects a pull request, fork repository, diffstat and normalized changed files', async () => {
  const sourceRepo = {
    uuid: '{22222222-2222-2222-2222-222222222222}',
    slug: 'api-fork',
    full_name: 'contributor/api-fork',
    is_private: true,
    mainbranch: { name: 'main' }
  };
  const destinationRepo = {
    uuid: '{11111111-1111-1111-1111-111111111111}',
    slug: 'api',
    full_name: 'pay/api',
    is_private: true,
    mainbranch: { name: 'main' }
  };
  const diff = `diff --git a/src/auth.js b/src/auth.js
--- a/src/auth.js
+++ b/src/auth.js
@@ -1,1 +1,1 @@
-old
+new
diff --git a/.env b/.env
new file mode 100644
--- /dev/null
+++ b/.env
@@ -0,0 +1,1 @@
+SECRET=abc
`;
  const client = fakeClient({
    diff,
    pullRequest: {
      id: 7,
      title: 'Forked fix',
      state: 'OPEN',
      source: {
        branch: { name: 'feature/auth' },
        commit: { hash: COMMIT },
        repository: sourceRepo
      },
      destination: {
        branch: { name: 'main' },
        commit: { hash: '1234567890abcdef' },
        repository: destinationRepo
      }
    },
    diffStat: [
      { new: { path: 'src/auth.js' }, lines_added: 1, lines_removed: 1, status: 'modified' },
      { old: { path: 'src/removed.js' }, lines_removed: 5, status: 'removed' }
    ]
  });
  client.getRepository = async workspace => workspace === 'contributor' ? sourceRepo : destinationRepo;

  const service = new PullRequestService();
  const result = await service.collectBitbucketPullRequest({
    workspace: 'pay',
    repositorySlug: 'api',
    pullRequestId: 7,
    sourcePullRequestId: 'pr-1',
    linkedIssues: ['CL-1']
  }, {
    client,
    limits: { maxChangedFiles: 40 }
  });

  assert.equal(result.repositories.length, 2);
  assert.equal(result.pullRequest.fork, true);
  assert.equal(result.pullRequest.sourceRepositoryId !== result.pullRequest.repositoryId, true);
  assert.deepEqual(result.changedFiles.map(file => file.path), ['src/auth.js', 'src/removed.js']);
  assert.equal(result.changedFiles.some(file => file.path === '.env'), false);
  assert.equal(result.warnings.some(warning => warning.code === 'SENSITIVE_OR_EXCLUDED_FILE_SKIPPED'), true);
  assert.equal(result.changedFiles[0].additions, 1);
  assert.equal(result.changedFiles[0].hunks.length, 1);
  assert.equal(result.pullRequest.sourceCommit, COMMIT);
});


test('User repository association resolves a branch to an immutable commit', async () => {
  const client = fakeClient();
  client.getBranch = async (workspace, repositorySlug, branch) => {
    assert.equal(branch, 'feature/auth');
    return { target: { hash: COMMIT } };
  };
  const service = new PullRequestService();

  const fromBranch = await service.resolveUserRepositoryAssociation({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'feature/auth'
  }, { client });
  assert.equal(fromBranch.commitHash, COMMIT);
  assert.equal(fromBranch.repository.defaultCommitHash, COMMIT);

  const fromCommit = await service.resolveUserRepositoryAssociation({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: COMMIT
  }, { client });
  assert.equal(fromCommit.commitHash, COMMIT);

  client.getBranch = async () => ({ target: {} });
  await assert.rejects(() => service.resolveUserRepositoryAssociation({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'missing-branch'
  }, { client }));
});
