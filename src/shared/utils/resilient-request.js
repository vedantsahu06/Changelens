/**
 * Shared resilience policy for Atlassian product API calls.
 *
 * Every call is bounded by a per-attempt timeout and a total elapsed-time
 * budget so one slow source cannot hang a Forge invocation. Only
 * idempotent operations are retried:
 *
 *   - GET/HEAD requests and explicitly marked read-only POST searches;
 *   - HTTP 429 and retryable 5xx responses;
 *   - timeouts and network rejections.
 *
 * Writes are never retried automatically because Forge product APIs do
 * not expose a general idempotency key. 401/403/404 and other 4xx
 * responses are never retried. A Retry-After value is respected only
 * when it fits inside the configured cap and remaining budget; otherwise
 * the response is returned to the caller so it can report a safe
 * limitation.
 */

export const RESILIENCE_DEFAULT_POLICY = Object.freeze({
  timeoutMs: 4000,
  maxAttempts: 3,
  baseDelayMs: 200,
  maxDelayMs: 1500,
  maxRetryAfterMs: 2000,
  maxElapsedMs: 6000
});


const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);


export class RequestTimeoutError extends Error {

  constructor(timeoutMs) {
    super('The Atlassian request timed out.');
    this.name = 'RequestTimeoutError';
    this.code = 'REQUEST_TIMEOUT';
    this.timeoutMs = timeoutMs;
  }

}


export class RequestCancelledError extends Error {

  constructor() {
    super('The Atlassian request was cancelled.');
    this.name = 'RequestCancelledError';
    this.code = 'REQUEST_CANCELLED';
  }

}


export function isRetryableStatus(status) {

  return RETRYABLE_STATUSES.has(Number(status));

}


export function parseRetryAfter(value, nowMs = Date.now()) {

  if (value === undefined || value === null || value === '') return null;

  const text = String(value).trim();

  if (/^\d+(\.\d+)?$/.test(text)) {
    return Math.max(0, Math.round(Number(text) * 1000));
  }

  const date = Date.parse(text);

  if (Number.isFinite(date)) {
    return Math.max(0, date - nowMs);
  }

  return null;
}


function headerValue(response, name) {

  const headers = response?.headers;

  if (!headers) return null;

  if (typeof headers.get === 'function') {
    const value = headers.get(name);

    if (value !== null && value !== undefined) return value;

    // Some test doubles are case-sensitive plain objects behind a Headers-like shape.
    return headers.get(name.toLowerCase()) ?? headers.get(name.toUpperCase());
  }

  if (typeof headers === 'object') {
    const key = Object.keys(headers)
      .find(candidate => candidate.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  }

  return null;
}


function defaultSleep(delayMs, signal) {

  return new Promise((resolve, reject) => {

    if (signal?.aborted) {
      reject(new RequestCancelledError());
      return;
    }

    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, delayMs);

    function onAbort() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new RequestCancelledError());
    }

    signal?.addEventListener?.('abort', onAbort, { once: true });

  });

}


function executeAttempt(operation, timeoutMs, signal) {

  return new Promise((resolve, reject) => {

    if (signal?.aborted) {
      reject(new RequestCancelledError());
      return;
    }

    let settled = false;
    let timer = null;

    function finish(callback, value) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      callback(value);
    }

    function onAbort() {
      finish(reject, new RequestCancelledError());
    }

    signal?.addEventListener?.('abort', onAbort, { once: true });

    timer = setTimeout(
      () => finish(reject, new RequestTimeoutError(timeoutMs)),
      timeoutMs
    );

    // A synchronous throw from operation() is also converted to a rejection.
    Promise.resolve()
      .then(operation)
      .then(
        response => finish(resolve, response),
        error => finish(reject, error)
      );

  });

}


function backoffDelay(attempt, baseDelayMs, maxDelayMs, random) {

  const exponential = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
  const jitterFactor = 0.5 + (Math.max(0, Math.min(1, random())) * 0.5);

  return Math.max(0, Math.round(exponential * jitterFactor));

}


/**
 * Executes `operation` with bounded timeout and retry behaviour.
 *
 * @param {() => Promise<object>} operation Returns a Forge Response-like object.
 * @param {object} [options]
 * @param {string} [options.method='GET']
 * @param {boolean} [options.idempotent] Explicitly mark read-only POSTs.
 * @param {AbortSignal} [options.signal]
 */
export async function requestWithResilience(operation, {
  method = 'GET',
  idempotent,
  timeoutMs = RESILIENCE_DEFAULT_POLICY.timeoutMs,
  maxAttempts = RESILIENCE_DEFAULT_POLICY.maxAttempts,
  baseDelayMs = RESILIENCE_DEFAULT_POLICY.baseDelayMs,
  maxDelayMs = RESILIENCE_DEFAULT_POLICY.maxDelayMs,
  maxRetryAfterMs = RESILIENCE_DEFAULT_POLICY.maxRetryAfterMs,
  maxElapsedMs = RESILIENCE_DEFAULT_POLICY.maxElapsedMs,
  signal = null,
  sleep = defaultSleep,
  random = Math.random,
  now = Date.now,
  onRetry = null
} = {}) {

  const normalizedMethod = String(method || 'GET').toUpperCase();

  const retryAllowed = idempotent === true ||
    (idempotent === undefined && (normalizedMethod === 'GET' || normalizedMethod === 'HEAD'));

  const attempts = retryAllowed ? Math.max(1, maxAttempts) : 1;

  const startedAt = now();

  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {

    if (signal?.aborted) throw new RequestCancelledError();

    const elapsed = now() - startedAt;
    const remaining = maxElapsedMs - elapsed;

    if (remaining <= 0) {
      if (lastError) throw lastError;
      throw new RequestTimeoutError(timeoutMs);
    }

    const attemptTimeout = Math.min(timeoutMs, remaining);

    let response = null;

    try {
      response = await executeAttempt(operation, attemptTimeout, signal);
    } catch (error) {

      if (error instanceof RequestCancelledError || signal?.aborted) {
        throw new RequestCancelledError();
      }

      lastError = error;

      // Errors such as an exhausted application request budget are
      // deliberately not retryable even for idempotent reads.
      if (!retryAllowed || attempt >= attempts || error?.nonRetryable) throw error;

      const delay = backoffDelay(attempt, baseDelayMs, maxDelayMs, random);

      if (now() - startedAt + delay >= maxElapsedMs) throw error;

      onRetry?.({ attempt, delayMs: delay, reason: error?.code || 'NETWORK_ERROR' });
      await sleep(delay, signal);
      continue;
    }

    const status = Number(response?.status);

    if (!retryAllowed || !isRetryableStatus(status) || attempt >= attempts) {
      return response;
    }

    const retryAfter = parseRetryAfter(headerValue(response, 'Retry-After'), now());

    if (retryAfter !== null && retryAfter > maxRetryAfterMs) {
      return response;
    }

    const delay = retryAfter !== null
      ? retryAfter
      : backoffDelay(attempt, baseDelayMs, maxDelayMs, random);

    if (now() - startedAt + delay >= maxElapsedMs) {
      return response;
    }

    onRetry?.({ attempt, delayMs: delay, reason: `HTTP_${status}` });
    await sleep(delay, signal);

  }

  if (lastError) throw lastError;

  throw new RequestTimeoutError(timeoutMs);

}
