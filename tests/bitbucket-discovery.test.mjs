import test from 'node:test';
import assert from 'node:assert/strict';

import {
  IssueEvidenceDiscoveryService,
  matchesIssueKey
} from '../src/modules/code-intelligence/services/issue-evidence-discovery.service.js';
import {
  RepositoryAssociationRepository
} from '../src/modules/code-intelligence/repositories/repository-association.repository.js';
import {
  BitbucketClientError
} from '../src/modules/code-intelligence/clients/bitbucket.client.js';
import {
  fakeClient,
  COMMIT
} from './fixtures/code-intelligence.fixture.mjs';


const OTHER_COMMIT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function memoryStorage() {
  const data = new Map();
  return {
    data,
    async get(key) { return data.get(key) ?? null; },
    async set(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); }
  };
}


test('Issue-key matching uses exact standalone tokens and is case-insensitive', () => {
  assert.equal(matchesIssueKey('PLAT-33571 fix login', 'PLAT-33571'), true);
  assert.equal(matchesIssueKey('feature/plat-33571-retry', 'PLAT-33571'), true);
  assert.equal(matchesIssueKey('PLAT-335710 should not match', 'PLAT-33571'), false);
  assert.equal(matchesIssueKey('PLAT-33571a should not match', 'PLAT-33571'), false);
  assert.equal(matchesIssueKey('XPLAT-33571 should not match', 'PLAT-33571'), false);
  assert.equal(matchesIssueKey('unrelated change', 'PLAT-33571'), false);
});


test('Discovery finds matching PRs, branches and commits for an associated repository', async () => {
  const client = fakeClient({
    pullRequests: [{
      id: 7,
      title: 'PLAT-33571 fix login handler',
      description: 'Implements the issue',
      state: 'OPEN',
      source: { branch: { name: 'feature/PLAT-33571' }, commit: { hash: COMMIT } },
      destination: { branch: { name: 'main' }, commit: { hash: OTHER_COMMIT } },
      links: { html: { href: 'https://bitbucket.org/pay/api/pull-requests/7' } }
    }, {
      id: 8,
      title: 'Unrelated cleanup',
      state: 'OPEN',
      source: { branch: { name: 'chore/cleanup' } },
      destination: { branch: { name: 'main' } }
    }],
    branches: [{
      name: 'feature/PLAT-33571',
      target: { hash: COMMIT }
    }, {
      name: 'main',
      target: { hash: OTHER_COMMIT }
    }],
    searchCommits: [{
      hash: OTHER_COMMIT,
      message: 'PLAT-33571 update tests',
      author: { raw: 'Dev' },
      date: '2026-01-01T00:00:00Z'
    }]
  });

  const service = new IssueEvidenceDiscoveryService();
  const result = await service.discover({
    client,
    issueKey: 'PLAT-33571',
    associations: [{
      workspace: 'pay',
      repositorySlug: 'api',
      associationType: 'USER_CONFIGURED'
    }]
  });

  assert.equal(result.prAssociations.length, 1);
  assert.equal(result.prAssociations[0].pullRequestId, 7);
  assert.equal(result.prAssociations[0].associationType, 'ISSUE_KEY_PR_MATCH');
  assert.deepEqual(result.prAssociations[0].linkedIssues, ['PLAT-33571']);

  const branchMatch = result.commitMatches.find(item => item.matchedIn === 'branch');
  assert.ok(branchMatch);
  assert.equal(branchMatch.associationType, 'ISSUE_KEY_BRANCH_MATCH');
  assert.equal(branchMatch.commitHash, COMMIT);

  const commitMatch = result.commitMatches.find(item => item.matchedIn === 'commit');
  assert.ok(commitMatch);
  assert.equal(commitMatch.associationType, 'ISSUE_KEY_COMMIT_MATCH');
  assert.equal(commitMatch.commitHash, OTHER_COMMIT);
  assert.deepEqual(result.warnings, []);
});


test('Discovery searches accessible workspace repositories when no association exists', async () => {
  const client = fakeClient({
    workspaces: [{ slug: 'pay' }],
    workspaceRepositories: [{
      slug: 'api',
      full_name: 'pay/api',
      mainbranch: { name: 'main' }
    }],
    pullRequests: [{
      id: 9,
      title: 'PLAT-33571 automatic discovery',
      state: 'MERGED',
      source: { branch: { name: 'feature/login' } },
      destination: { branch: { name: 'main' } }
    }]
  });

  const service = new IssueEvidenceDiscoveryService();
  const result = await service.discover({
    client,
    issueKey: 'PLAT-33571',
    associations: []
  });

  assert.equal(result.discoveredRepositories.length, 1);
  assert.equal(result.discoveredRepositories[0].fullName, 'pay/api');
  assert.equal(result.prAssociations.length, 1);
  assert.equal(result.prAssociations[0].workspace, 'pay');
  assert.equal(result.prAssociations[0].repositorySlug, 'api');
  assert.ok(client.calls.some(call => call[0] === 'listUserWorkspaces'));
  assert.ok(client.calls.some(call =>
    call[0] === 'listWorkspaceRepositories' && call[1] === 'pay'
  ));
});


test('Discovery reports pagination truncation and structured search failures', async () => {
  const client = fakeClient({
    paginationComplete: false,
    pullRequests: [],
    branches: () => {
      throw new BitbucketClientError('RESOURCE_NOT_FOUND', 'provider body');
    },
    searchCommits: () => {
      throw new BitbucketClientError('AUTHORIZATION_EXPIRED', 'secret');
    }
  });

  const service = new IssueEvidenceDiscoveryService();
  await assert.rejects(
    () => service.discover({
      client,
      issueKey: 'PLAT-33571',
      associations: [{ workspace: 'pay', repositorySlug: 'api' }]
    }),
    error => error.code === 'AUTHORIZATION_EXPIRED'
  );

  const partialClient = fakeClient({
    paginationComplete: false,
    pullRequests: [],
    branches: () => {
      throw new BitbucketClientError('RESOURCE_NOT_FOUND', 'provider body');
    },
    searchCommits: []
  });
  const partial = await service.discover({
    client: partialClient,
    issueKey: 'PLAT-33571',
    associations: [{ workspace: 'pay', repositorySlug: 'api' }]
  });
  assert.ok(partial.warnings.some(item => item.code === 'DISCOVERY_RESULTS_TRUNCATED'));
  assert.ok(partial.warnings.some(item => item.code === 'RESOURCE_NOT_FOUND'));
  assert.doesNotMatch(JSON.stringify(partial), /provider body/);
});


test('Repository associations are isolated per user and cloud tenant', async () => {
  const storage = memoryStorage();
  const repository = new RepositoryAssociationRepository({ storage });
  const userA = { accountId: 'account-a', cloudId: 'cloud-1' };
  const userB = { accountId: 'account-b', cloudId: 'cloud-1' };
  const sameUserOtherTenant = { accountId: 'account-a', cloudId: 'cloud-2' };

  await repository.save('PLAT-33571', {
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  }, userA);
  await repository.save('PLAT-33571', {
    workspace: 'other',
    repositorySlug: 'web',
    selectedRef: 'main'
  }, userB);

  const listA = await repository.list('PLAT-33571', userA);
  const listB = await repository.list('PLAT-33571', userB);
  const listOtherTenant = await repository.list('PLAT-33571', sameUserOtherTenant);

  assert.deepEqual(listA.map(item => item.repositorySlug), ['api']);
  assert.deepEqual(listB.map(item => item.repositorySlug), ['web']);
  assert.deepEqual(listOtherTenant, []);
  assert.deepEqual(await repository.list('PLAT-33571'), []);

  await repository.remove('PLAT-33571', {
    workspace: 'pay',
    repositorySlug: 'api'
  }, userA);
  assert.deepEqual(await repository.list('PLAT-33571', userA), []);
  assert.equal((await repository.list('PLAT-33571', userB)).length, 1);

  await assert.rejects(
    () => repository.save('PLAT-33571', {
      workspace: 'pay',
      repositorySlug: 'api',
      selectedRef: 'main'
    }, {}),
    /REPOSITORY_ASSOCIATION_CONTEXT_REQUIRED/
  );
});
