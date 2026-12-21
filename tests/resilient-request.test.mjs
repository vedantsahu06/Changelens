import test from 'node:test';
import assert from 'node:assert/strict';

import {
  requestWithResilience,
  parseRetryAfter,
  isRetryableStatus,
  RequestTimeoutError,
  RequestCancelledError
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

const instantSleep = async (ms, calls) => { calls?.push(ms); };


test('Successful idempotent request returns the response after one attempt', async () => {
  let calls = 0;
  const res = await requestWithResilience(async () => {
    calls += 1;
    return response(200);
  }, { sleep: instantSleep, random: () => 0, now: () => 0 });

  assert.equal(res.status, 200);
  assert.equal(calls, 1);
});


test('Timeout rejects safely and is retried up to the bounded attempt limit', async () => {
  let calls = 0;
  const res = await requestWithResilience(async () => {
    calls += 1;
    if (calls < 3) return new Promise(() => {});
    return response(200);
  }, {
    timeoutMs: 10,
    maxAttempts: 3,
    baseDelayMs: 1,
    maxDelayMs: 2,
    maxElapsedMs: 1000,
    sleep: () => Promise.resolve(),
    random: () => 0,
    now: () => 0
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 3);

  let timedOutCalls = 0;
  await assert.rejects(
    requestWithResilience(async () => {
      timedOutCalls += 1;
      return new Promise(() => {});
    }, {
      timeoutMs: 5,
      maxAttempts: 2,
      baseDelayMs: 1,
      maxDelayMs: 2,
      maxElapsedMs: 100,
      sleep: () => Promise.resolve(),
      random: () => 0,
      now: () => 0
    }),
    error => error instanceof RequestTimeoutError && error.code === 'REQUEST_TIMEOUT'
  );
  assert.equal(timedOutCalls, 2);
});


test('429 with Retry-After waits the requested bounded delay and retries', async () => {
  const sleeps = [];
  let calls = 0;
  let clock = 0;

  const res = await requestWithResilience(async () => {
    calls += 1;
    return calls === 1 ? response(429, { 'Retry-After': '1' }) : response(200);
  }, {
    maxAttempts: 2,
    maxRetryAfterMs: 5000,
    maxElapsedMs: 10000,
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    now: () => clock
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [1000]);
});


test('429 without Retry-After uses bounded jittered exponential backoff', async () => {
  const sleeps = [];
  let calls = 0;
  let clock = 0;

  const res = await requestWithResilience(async () => {
    calls += 1;
    return calls < 3 ? response(429) : response(200);
  }, {
    maxAttempts: 3,
    baseDelayMs: 100,
    maxDelayMs: 250,
    maxElapsedMs: 10000,
    random: () => 1,
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    now: () => clock
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [100, 200]);
});


test('Retry-After above the safe cap is respected by not retrying', async () => {
  let calls = 0;
  const res = await requestWithResilience(async () => {
    calls += 1;
    return response(429, { 'Retry-After': '30' });
  }, {
    maxRetryAfterMs: 2000,
    maxElapsedMs: 10000,
    sleep: instantSleep,
    now: () => 0
  });

  assert.equal(res.status, 429);
  assert.equal(calls, 1);
});


test('403, 404 and other non-retryable responses are not retried', async () => {
  for (const status of [400, 401, 403, 404, 409]) {
    let calls = 0;
    const res = await requestWithResilience(async () => {
      calls += 1;
      return response(status);
    }, { maxAttempts: 3, sleep: instantSleep, now: () => 0 });

    assert.equal(res.status, status);
    assert.equal(calls, 1, `HTTP ${status} must not be retried`);
  }
});


test('500/502/503 are retried up to the attempt limit then returned', async () => {
  let calls = 0;
  const res = await requestWithResilience(async () => {
    calls += 1;
    return response(calls === 1 ? 503 : 500);
  }, {
    maxAttempts: 3,
    sleep: instantSleep,
    random: () => 0,
    now: () => 0
  });

  assert.equal(res.status, 500);
  assert.equal(calls, 3);
});


test('Network rejection is retried for idempotent calls and fails after the limit', async () => {
  let calls = 0;
  await assert.rejects(
    requestWithResilience(async () => {
      calls += 1;
      throw new Error('socket reset');
    }, {
      maxAttempts: 2,
      sleep: instantSleep,
      random: () => 0,
      now: () => 0
    }),
    /socket reset/
  );
  assert.equal(calls, 2);
});


test('Cancellation stops before the next attempt and during backoff', async () => {
  const controller = new AbortController();
  controller.abort();

  let calls = 0;
  await assert.rejects(
    requestWithResilience(async () => {
      calls += 1;
      return response(200);
    }, { signal: controller.signal }),
    error => error instanceof RequestCancelledError
  );
  assert.equal(calls, 0);

  const waitController = new AbortController();
  let waitCalls = 0;
  const pending = requestWithResilience(async () => {
    waitCalls += 1;
    return response(429);
  }, {
    maxAttempts: 2,
    sleep: (delay, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new RequestCancelledError()), { once: true });
    }),
    signal: waitController.signal,
    now: () => 0
  });
  await Promise.resolve();
  await Promise.resolve();
  waitController.abort();
  await assert.rejects(pending, error => error instanceof RequestCancelledError);
  assert.equal(waitCalls, 1);
});


test('A write operation is never retried even on 429, 500 or network rejection', async () => {
  for (const outcome of [response(429), response(500), new Error('network reset')]) {
    let calls = 0;
    const operation = async () => {
      calls += 1;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };

    if (outcome instanceof Error) {
      await assert.rejects(
        requestWithResilience(operation, { method: 'POST', maxAttempts: 3, sleep: instantSleep }),
        /network reset/
      );
    } else {
      const res = await requestWithResilience(operation, {
        method: 'POST',
        idempotent: false,
        maxAttempts: 3,
        sleep: instantSleep,
        now: () => 0
      });
      assert.equal(res.status, outcome.status);
    }

    assert.equal(calls, 1, 'write must be attempted once');
  }
});


test('Explicitly idempotent read-only POST searches may be retried', async () => {
  let calls = 0;
  const res = await requestWithResilience(async () => {
    calls += 1;
    return calls === 1 ? response(502) : response(200);
  }, {
    method: 'POST',
    idempotent: true,
    maxAttempts: 2,
    sleep: instantSleep,
    random: () => 0,
    now: () => 0
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 2);
});


test('The total elapsed-time budget stops retries before exceeding the cap', async () => {
  let calls = 0;
  let clock = 0;
  const sleeps = [];

  const res = await requestWithResilience(async () => {
    calls += 1;
    return response(503);
  }, {
    maxAttempts: 5,
    baseDelayMs: 100,
    maxDelayMs: 200,
    maxElapsedMs: 250,
    random: () => 1,
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    now: () => clock
  });

  assert.equal(res.status, 503);
  assert.equal(calls, 2, 'second attempt happens but third would exceed the budget');
  assert.deepEqual(sleeps, [100]);
});


test('Retry-After parsing supports seconds and HTTP dates and helper statuses', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfter('2', now), 2000);
  assert.equal(parseRetryAfter(new Date(now + 4000).toUTCString(), now), 4000);
  assert.equal(parseRetryAfter('invalid', now), null);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(200), false);
});
