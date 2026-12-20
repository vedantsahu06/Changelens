import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BitbucketClient,
  BitbucketClientError,
  BitbucketWriteOperationError
} from '../src/modules/code-intelligence/clients/bitbucket.client.js';
import { BitbucketAuthService } from '../src/modules/code-intelligence/services/bitbucket-auth.service.js';
import { COMMIT } from './fixtures/code-intelligence.fixture.mjs';


const json = (body, status = 200, headers = {}) => new Response(
  JSON.stringify(body),
  {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  }
);

function clientWithTransport(transport, options = {}) {
  return new BitbucketClient({
    transport,
    ...options,
    sleep: async () => {}
  });
}


test('Client only issues GET requests and rejects write operations', async () => {
  const requests = [];
  const client = clientWithTransport(async (path, init) => {
    requests.push({ path, init });
    return json({ values: [] });
  });

  await client.listPullRequestCommits('pay', 'api', 7);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, 'GET');
  assert.equal(requests[0].path, '/2.0/repositories/pay/api/pullrequests/7/commits');

  // Auth transport itself refuses a write even if a caller tries one.
  const auth = new BitbucketAuthService({
    providerFactory: () => ({
      async hasCredentials() { return true; },
      async fetch(path, init) { return json({ path, init }); }
    })
  });
  const transport = await auth.getAuthorizedTransport({
    accountId: 'a',
    cloudId: 'c'
  });
  await assert.rejects(
    () => transport('/2.0/repositories/pay/api', { method: 'DELETE' }),
    error => error.code === 'READ_ONLY_VIOLATION'
  );
  assert.ok(new BitbucketWriteOperationError('POST') instanceof BitbucketClientError);
});


test('Repository identifiers, file paths and branch names reject traversal and injection', async () => {
  let called = false;
  const client = clientWithTransport(async () => {
    called = true;
    return json({});
  });

  for (const [workspace, repository] of [
    ['../pay', 'api'],
    ['pay', '..'],
    ['pay', 'api?x=1'],
    ['', 'api'],
    ['pay', 'api/evil']
  ]) {
    await assert.rejects(() => client.getRepository(workspace, repository));
  }

  for (const path of ['../secret.js', '/etc/passwd', 'src/%2e%2e/secret.js', 'src\\secret.js', 'src//x.js']) {
    await assert.rejects(
      () => client.getRepositoryFile('pay', 'api', COMMIT, path),
      error => error.code === 'INVALID_FILE_PATH'
    );
  }

  await assert.rejects(
    () => client.getBranch('pay', 'api', 'feature/../../evil'),
    error => error.code === 'INVALID_REFERENCE'
  );
  await assert.rejects(
    () => client.getCommit('pay', 'api', 'not-a-hash'),
    error => error.code === 'INVALID_COMMIT_HASH'
  );
  assert.equal(called, false);
});


test('Requests, pagination links and redirects are restricted to the Bitbucket API host', async () => {
  const client = clientWithTransport(async () => json({}));

  await assert.rejects(
    () => client.requestJson('https://evil.example/2.0/repositories/pay/api'),
    error => error.code === 'UNSAFE_URL'
  );
  await assert.rejects(
    () => client.requestJson('http://api.bitbucket.org/2.0/repositories/pay/api'),
    error => error.code === 'UNSAFE_URL'
  );
  await assert.rejects(
    () => client.requestJson('https://user:pass@api.bitbucket.org/2.0/repositories/pay/api'),
    error => error.code === 'UNSAFE_URL'
  );
  await assert.rejects(
    () => client.requestJson('https://api.bitbucket.org/2.0/repositories/pay/../secret'),
    error => error.code === 'UNSAFE_URL'
  );

  const maliciousPagination = clientWithTransport(async () => json({
    values: [],
    next: 'https://evil.example/2.0/repositories/pay/api/next'
  }));
  await assert.rejects(
    () => maliciousPagination.getPullRequestDiffStat('pay', 'api', 7),
    error => error.code === 'UNSAFE_PAGINATION_URL'
  );

  const redirectToEvil = clientWithTransport(async () => new Response('', {
    status: 302,
    headers: { location: 'https://evil.example/steal' }
  }));
  await assert.rejects(
    () => redirectToEvil.getPullRequestDiffStat('pay', 'api', 7),
    error => error.code === 'UNSAFE_URL'
  );

  let redirectCalls = 0;
  const allowedRedirect = clientWithTransport(async path => {
    redirectCalls += 1;
    if (redirectCalls === 1) {
      return new Response('', {
        status: 302,
        headers: { location: '/2.0/repositories/pay/api' }
      });
    }
    return json({ values: [], path });
  });
  const result = await allowedRedirect.getPullRequestDiffStat('pay', 'api', 7);
  assert.deepEqual(result, []);
  assert.equal(redirectCalls, 2);
});


test('HTTP statuses map to safe error codes and only transient failures retry', async () => {
  const expectations = [
    [401, 'AUTHORIZATION_EXPIRED', 1],
    [403, 'REPOSITORY_ACCESS_DENIED', 1],
    [404, 'RESOURCE_NOT_FOUND', 1],
    [500, 'PROVIDER_UNAVAILABLE', 3]
  ];

  for (const [status, code, calls] of expectations) {
    let attempts = 0;
    const client = clientWithTransport(async () => {
      attempts += 1;
      return json({ message: 'secret upstream body' }, status);
    }, { limits: { maxAttempts: 3 } });

    await assert.rejects(
      () => client.getRepository('pay', 'api'),
      error => {
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /secret upstream body/);
        return true;
      }
    );
    assert.equal(attempts, calls, code);
  }

  let rateAttempts = 0;
  const rateLimited = clientWithTransport(async () => {
    rateAttempts += 1;
    if (rateAttempts === 1) {
      return json({}, 429, { 'retry-after': '1' });
    }
    return json({ slug: 'api' });
  }, { limits: { maxAttempts: 3 } });
  const repo = await rateLimited.getRepository('pay', 'api');
  assert.equal(repo.slug, 'api');
  assert.equal(rateAttempts, 2);

  let retryAfterAttempts = 0;
  const tooLong = clientWithTransport(async () => {
    retryAfterAttempts += 1;
    return json({}, 429, { 'retry-after': '999' });
  }, { limits: { maxAttempts: 3 } });
  await assert.rejects(
    () => tooLong.getRepository('pay', 'api'),
    error => error.code === 'RATE_LIMITED'
  );
  assert.equal(retryAfterAttempts, 1);
});


test('Timeouts become safe provider timeouts', async () => {
  const client = clientWithTransport(
    () => new Promise(() => {}),
    { limits: { timeoutMs: 5, maxAttempts: 1, maxElapsedMs: 200 } }
  );
  await assert.rejects(
    () => client.getRepository('pay', 'api'),
    error => error.code === 'PROVIDER_TIMEOUT'
  );
});


test('Response size, content type and JSON validation are enforced', async () => {
  const oversized = clientWithTransport(async () => json(
    { value: 'A'.repeat(2000) },
    200,
    { 'content-length': '5000' }
  ), { limits: { maxResponseBytes: 100 } });
  await assert.rejects(
    () => oversized.getRepository('pay', 'api'),
    error => error.code === 'RESPONSE_TOO_LARGE'
  );

  const wrongType = clientWithTransport(async () => new Response(
    JSON.stringify({ slug: 'api' }),
    { status: 200, headers: { 'content-type': 'text/html' } }
  ));
  await assert.rejects(
    () => wrongType.getRepository('pay', 'api'),
    error => error.code === 'UNEXPECTED_CONTENT_TYPE'
  );

  const htmlDiff = clientWithTransport(async () => new Response('<html>login</html>', {
    status: 200,
    headers: { 'content-type': 'text/html' }
  }));
  await assert.rejects(
    () => htmlDiff.getPullRequestDiff('pay', 'api', 7),
    error => error.code === 'UNEXPECTED_CONTENT_TYPE'
  );

  const invalidJson = clientWithTransport(async () => new Response('{bad', {
    status: 200,
    headers: { 'content-type': 'application/json' }
  }));
  await assert.rejects(
    () => invalidJson.getRepository('pay', 'api'),
    error => error.code === 'INVALID_PROVIDER_RESPONSE'
  );

  const truncatedDiff = clientWithTransport(async () => new Response('x'.repeat(500), {
    status: 200,
    headers: { 'content-type': 'text/plain' }
  }), { limits: { maxDiffBytes: 100 } });
  const diff = await truncatedDiff.getPullRequestDiff('pay', 'api', 7);
  assert.equal(diff.truncated, true);
  assert.equal(diff.bytes, 100);
});


test('Bitbucket user, workspace, PR, branch and commit endpoints use read-only GET paths', async () => {
  const requests = [];
  const client = clientWithTransport(async (path, init) => {
    requests.push({ path, init });
    if (path === '/2.0/user') {
      return json({ account_id: 'bb-account', display_name: 'Dana' });
    }
    if (path === '/2.0/user/workspaces') {
      return json({ values: [{ slug: 'pay' }] });
    }
    if (path === '/2.0/repositories/pay' || path.startsWith('/2.0/repositories/pay?')) {
      return json({ values: [{ slug: 'api', full_name: 'pay/api' }] });
    }
    if (path.includes('/pullrequests?')) {
      return json({
        values: [{
          id: 7,
          title: 'PLAT-33571 fix login',
          state: 'OPEN',
          source: { branch: { name: 'feature/PLAT-33571' }, commit: { hash: COMMIT } },
          destination: { branch: { name: 'main' }, commit: { hash: COMMIT } }
        }]
      });
    }
    if (path.includes('/refs/branches?')) {
      return json({ values: [{ name: 'feature/PLAT-33571', target: { hash: COMMIT } }] });
    }
    if (path.includes('/commits?')) {
      return json({ values: [{ hash: COMMIT, message: 'PLAT-33571 fix login' }] });
    }
    if (path.includes('/pullrequests/7/diffstat')) {
      return json({ values: [{ new: { path: 'src/auth.js' }, status: 'modified' }] });
    }
    if (path.includes('/pullrequests/7/diff')) {
      return new Response('diff --git a/src/auth.js b/src/auth.js\n', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      });
    }
    if (path.includes(`/src/${COMMIT}/src/auth.js`)) {
      return new Response('export const login = () => true;\n', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      });
    }
    return json({ values: [] });
  });

  const user = await client.getCurrentUser();
  assert.equal(user.account_id, 'bb-account');

  const workspaces = await client.listUserWorkspaces();
  assert.equal(workspaces[0].slug, 'pay');

  const repositories = await client.listWorkspaceRepositories('pay');
  assert.equal(repositories[0].full_name, 'pay/api');

  const pullRequests = await client.listPullRequests('pay', 'api');
  assert.equal(pullRequests[0].id, 7);

  const branches = await client.listBranches('pay', 'api', {
    query: 'name ~ "PLAT-33571"'
  });
  assert.equal(branches[0].name, 'feature/PLAT-33571');

  const commits = await client.listCommits('pay', 'api', { include: 'main' });
  assert.equal(commits[0].hash, COMMIT);

  const diffStat = await client.getPullRequestDiffStat('pay', 'api', 7);
  assert.equal(diffStat[0].new.path, 'src/auth.js');

  const diff = await client.getPullRequestDiff('pay', 'api', 7);
  assert.match(diff.text, /diff --git/);

  const source = await client.getRepositoryFile('pay', 'api', COMMIT, 'src/auth.js');
  assert.match(source.text, /export const login/);

  // Every call is a GET and URLs stay on api.bitbucket.org under /2.0/.
  assert.ok(requests.length >= 9);
  for (const request of requests) {
    assert.equal(request.init.method, 'GET');
  }
  assert.ok(requests.some(request => request.path === '/2.0/user'));
  assert.ok(requests.some(request =>
    /\/2\.0\/repositories\/pay\/api\/pullrequests\?/.test(request.path) &&
    /(?:^|[?&])state=OPEN/.test(request.path) &&
    /(?:^|[?&])state=MERGED/.test(request.path)
  ));
  assert.ok(requests.some(request =>
    /refs\/branches\?q=name/.test(request.path)
  ));
  assert.ok(requests.some(request =>
    /commits\?include=main/.test(request.path)
  ));
  assert.ok(requests.some(request =>
    /src\/abcdef1234567890abcdef1234567890abcdef12\/src\/auth\.js$/.test(request.path)
  ));
});


test('Empty repository lists are success while API failures remain structured errors', async () => {
  const empty = clientWithTransport(async () => json({ values: [] }));
  assert.deepEqual(await empty.listWorkspaceRepositories('pay'), []);
  assert.deepEqual(await empty.listPullRequests('pay', 'api'), []);

  for (const [status, code] of [
    [401, 'AUTHORIZATION_EXPIRED'],
    [403, 'REPOSITORY_ACCESS_DENIED'],
    [404, 'RESOURCE_NOT_FOUND'],
    [429, 'RATE_LIMITED']
  ]) {
    const failing = clientWithTransport(
      async () => json({ message: 'secret body' }, status, { 'retry-after': '999' }),
      { limits: { maxAttempts: 1 } }
    );
    await assert.rejects(
      () => failing.listWorkspaceRepositories('pay'),
      error => {
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /secret body/);
        return true;
      }
    );
  }

  const network = clientWithTransport(async () => {
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  }, { limits: { maxAttempts: 1 } });
  await assert.rejects(
    () => network.getCurrentUser(),
    error => error.code === 'PROVIDER_UNAVAILABLE'
  );
});


test('Pagination is bounded and budget exhaustion is non-retryable', async () => {
  let pageCalls = 0;
  const paged = clientWithTransport(async () => {
    pageCalls += 1;
    return json({
      values: [{ id: pageCalls }],
      next: pageCalls === 1
        ? 'https://api.bitbucket.org/2.0/repositories/pay/api/pullrequests/7/commits?page=2'
        : 'https://api.bitbucket.org/2.0/repositories/pay/api/pullrequests/7/commits?page=3'
    });
  }, { limits: { maxPaginationPages: 2 } });

  const items = await paged.getPullRequestDiffStat('pay', 'api', 7);
  assert.equal(items.length, 2);
  assert.equal(paged.lastPaginationComplete, false);

  let budgetCalls = 0;
  const budgeted = clientWithTransport(async () => {
    budgetCalls += 1;
    return json({ values: [] });
  }, { limits: { maxApiRequests: 1 } });
  await budgeted.getRepository('pay', 'api');
  await assert.rejects(
    () => budgeted.getRepository('pay', 'api'),
    error => error.code === 'REQUEST_BUDGET_EXHAUSTED' && error.nonRetryable === true
  );
  assert.equal(budgetCalls, 1);

  // A retryable 500 cannot retry past the request budget.
  let retryBudgetCalls = 0;
  const boundedRetry = clientWithTransport(async () => {
    retryBudgetCalls += 1;
    return json({}, 500);
  }, { limits: { maxApiRequests: 1, maxAttempts: 3 } });
  await assert.rejects(
    () => boundedRetry.getRepository('pay', 'api'),
    error => error.code === 'REQUEST_BUDGET_EXHAUSTED'
  );
  assert.equal(retryBudgetCalls, 1);
});
