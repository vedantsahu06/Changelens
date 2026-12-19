import test from 'node:test';
import assert from 'node:assert/strict';

import {
  jiraRequest,
  confluenceRequest,
  teamworkGraphRequest
} from '../src/shared/utils/forge-request.js';
import {
  RequestTimeoutError
} from '../src/shared/utils/resilient-request.js';


function response(status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const key = Object.keys(headers).find(item => item.toLowerCase() === name.toLowerCase());
        return key ? headers[key] : null;
      }
    }
  };
}


test('jiraRequest sends read requests through bounded retries with the same arguments', async () => {
  const calls = [];
  let clock = 0;

  const result = await jiraRequest({
    path: '/rest/api/3/issue/PAY-1',
    options: { method: 'GET', headers: { Accept: 'application/json' } },
    requester: async (path, options) => {
      calls.push({ path, options });
      return calls.length === 1 ? response(429, { 'Retry-After': '1' }) : response(200);
    },
    policy: {
      sleep: async ms => { clock += ms; },
      now: () => clock,
      random: () => 0,
      maxElapsedMs: 5000,
      maxRetryAfterMs: 2000
    }
  });

  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, '/rest/api/3/issue/PAY-1');
  assert.deepEqual(calls[0].options, calls[1].options);
  assert.equal(clock, 1000);
});


test('jiraRequest does not retry 401/403/404 reads', async () => {
  for (const status of [401, 403, 404]) {
    let calls = 0;

    const result = await jiraRequest({
      path: '/rest/api/3/issue/PAY-1',
      requester: async () => {
        calls += 1;
        return response(status);
      },
      policy: {
        maxAttempts: 3,
        sleep: async () => {},
        now: () => 0
      }
    });

    assert.equal(result.status, status);
    assert.equal(calls, 1, `HTTP ${status} should not be retried`);
  }
});


test('jiraRequest never retries writes on 429, 503 or network failures', async () => {
  for (const outcome of [response(429), response(503), new Error('socket reset')]) {
    let calls = 0;

    const operation = jiraRequest({
      path: '/rest/api/3/issue',
      options: { method: 'POST', body: '{"fields":{}}' },
      requester: async () => {
        calls += 1;
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      policy: {
        maxAttempts: 4,
        sleep: async () => {},
        now: () => 0
      }
    });

    if (outcome instanceof Error) {
      await assert.rejects(operation, /socket reset/);
    } else {
      const result = await operation;
      assert.equal(result.status, outcome.status);
    }

    assert.equal(calls, 1, 'writes must be attempted once');
  }
});


test('jiraRequest bounds both reads and writes with the shared timeout policy', async () => {
  for (const method of ['GET', 'POST']) {
    let calls = 0;

    await assert.rejects(
      jiraRequest({
        path: '/rest/api/3/issue',
        options: { method },
        requester: async () => {
          calls += 1;
          return new Promise(() => {});
        },
        policy: {
          timeoutMs: 5,
          maxAttempts: 1,
          sleep: async () => {},
          now: () => 0
        }
      }),
      error => error instanceof RequestTimeoutError && error.code === 'REQUEST_TIMEOUT'
    );

    assert.equal(calls, 1);
  }
});


test('Read-only POST searches can be explicitly marked idempotent', async () => {
  let calls = 0;

  const result = await jiraRequest({
    path: '/rest/api/3/search/jql',
    options: { method: 'POST' },
    idempotent: true,
    requester: async () => {
      calls += 1;
      return calls === 1 ? response(503) : response(200);
    },
    policy: {
      maxAttempts: 2,
      sleep: async () => {},
      random: () => 0,
      now: () => 0
    }
  });

  assert.equal(result.status, 200);
  assert.equal(calls, 2);
});


test('confluenceRequest retries bounded reads, respects writes and timeout', async () => {
  let readCalls = 0;
  let clock = 0;

  const read = await confluenceRequest({
    path: '/wiki/api/v2/pages/123',
    requester: async () => {
      readCalls += 1;
      return readCalls === 1 ? response(429, { 'Retry-After': '1' }) : response(200);
    },
    policy: {
      sleep: async ms => { clock += ms; },
      now: () => clock,
      maxElapsedMs: 5000
    }
  });

  assert.equal(read.status, 200);
  assert.equal(readCalls, 2);
  assert.equal(clock, 1000);

  let writeCalls = 0;
  const write = await confluenceRequest({
    path: '/wiki/api/v2/pages/123',
    options: { method: 'DELETE' },
    requester: async () => {
      writeCalls += 1;
      return response(503);
    },
    policy: { maxAttempts: 3, sleep: async () => {}, now: () => 0 }
  });

  assert.equal(write.status, 503);
  assert.equal(writeCalls, 1);

  let timeoutCalls = 0;
  await assert.rejects(
    confluenceRequest({
      path: '/wiki/api/v2/pages/123',
      requester: async () => {
        timeoutCalls += 1;
        return new Promise(() => {});
      },
      policy: { timeoutMs: 5, maxAttempts: 1, sleep: async () => {}, now: () => 0 }
    }),
    error => error instanceof RequestTimeoutError
  );
  assert.equal(timeoutCalls, 1);
});


test('teamworkGraphRequest treats GraphQL reads as idempotent and forwards arguments', async () => {
  const calls = [];
  let clock = 0;

  const result = await teamworkGraphRequest({
    query: 'query Test($issueId: ID!) { issue(id: $issueId) { id } }',
    variables: { issueId: 'ari:cloud:jira::issue/1' },
    requester: async (query, variables) => {
      calls.push({ query, variables });
      return calls.length === 1 ? response(503) : response(200);
    },
    policy: {
      maxAttempts: 2,
      sleep: async ms => { clock += ms; },
      now: () => clock,
      random: () => 0
    }
  });

  assert.equal(result.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].variables, calls[1].variables);
  assert.equal(calls[0].query, calls[1].query);
});
