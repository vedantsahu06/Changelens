/**
 * Read-only Bitbucket Cloud REST API 2.0 client.
 *
 * Security properties:
 * - Only GET is allowed. Non-GET methods are rejected before any transport
 *   call regardless of credential privileges.
 * - Forge's external OAuth provider performs authenticated fetches and
 *   injects bearer tokens; this client never stores, logs or forwards tokens.
 * - All request, redirect and pagination URLs are validated against
 *   https://api.bitbucket.org/2.0 before use. Arbitrary hosts, credentials in
 *   URLs and path traversal are rejected.
 * - Response sizes, timeouts, retries, pagination and total request count
 *   are bounded.
 */

import { requestWithResilience } from '../../../shared/utils/resilient-request.js';
import { RequestBudget } from '../utils/request-budget.js';
import { normalizeRepoPath } from '../utils/path-validation.js';
import { CODE_INTELLIGENCE_LIMITS } from '../config/code-intelligence.config.js';


const ALLOWED_HOST = 'api.bitbucket.org';
const ALLOWED_PREFIX = '/2.0/';
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._-]+$/;
const COMMIT_PATTERN = /^[0-9a-fA-F]{7,40}$/;


export class BitbucketClientError extends Error {
  constructor(code, message, { status = null, retryable = false, details = null } = {}) {
    super(message);
    this.name = 'BitbucketClientError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.nonRetryable = !retryable;
    this.details = details;
  }
}


export class BitbucketWriteOperationError extends BitbucketClientError {
  constructor(method) {
    super(
      'READ_ONLY_VIOLATION',
      `Bitbucket integration is read-only; refused ${String(method || 'unknown').toUpperCase()} request.`,
      { retryable: false }
    );
    this.name = 'BitbucketWriteOperationError';
  }
}


function headerValue(response, name) {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    if (value !== null && value !== undefined) return value;
    return headers.get(name.toLowerCase()) ?? headers.get(name.toUpperCase());
  }
  if (typeof headers === 'object') {
    const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  }
  return null;
}


function validateIdentifier(value, name) {
  const text = String(value ?? '');
  if (!text || !IDENTIFIER_PATTERN.test(text) || text === '.' || text === '..') {
    throw new BitbucketClientError('INVALID_REPOSITORY_IDENTIFIER', `Invalid Bitbucket ${name}.`);
  }
  return text;
}


function validateCommitHash(value) {
  const text = String(value ?? '');
  if (!COMMIT_PATTERN.test(text)) {
    throw new BitbucketClientError('INVALID_COMMIT_HASH', 'A valid immutable commit hash is required.');
  }
  return text.toLowerCase();
}


function validatePullRequestId(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new BitbucketClientError('INVALID_PULL_REQUEST_ID', 'A positive pull request ID is required.');
  }
  return number;
}


function validateBranchName(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255 || text.includes('\\') || text.includes('\0')) {
    throw new BitbucketClientError('INVALID_REFERENCE', 'Invalid Bitbucket branch reference.');
  }
  const parts = text.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || !IDENTIFIER_PATTERN.test(part))) {
    throw new BitbucketClientError('INVALID_REFERENCE', 'Invalid Bitbucket branch reference.');
  }
  return text;
}


function encodePathSegments(path) {
  return path.split('/').map(segment => encodeURIComponent(segment)).join('/');
}


function buildQuery(params) {
  const parts = [];
  for (const [name, rawValue] of Object.entries(params || {})) {
    if (rawValue === null || rawValue === undefined || rawValue === '') continue;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    for (const value of values) {
      const text = String(value);
      if (/[\u0000-\u001f\u007f\\]/.test(text) || text.length > 500) {
        throw new BitbucketClientError('INVALID_QUERY', 'Invalid Bitbucket query parameter.');
      }
      // Keep branch slashes readable in query parameters; the values that
      // reach this helper are already validated identifiers/refs/issue keys.
      const encoded = encodeURIComponent(text).replace(/%2F/gi, '/');
      parts.push(`${encodeURIComponent(name)}=${encoded}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}


function validateRelativePathOrUrl(value) {
  if (typeof value !== 'string' || !value) {
    throw new BitbucketClientError('INVALID_URL', 'A Bitbucket API path is required.');
  }

  // Reject traversal and encoded separators before URL normalisation can
  // silently collapse "/../" segments into a different path.
  if (
    value.includes('\\') ||
    /(^|\/)\.\.?(\/|$|\?|#)/.test(value) ||
    /%2e|%2f|%5c/i.test(value)
  ) {
    throw new BitbucketClientError('UNSAFE_URL', 'Path traversal is not allowed in Bitbucket API URLs.');
  }

  let url;
  try {
    url = value.startsWith('https://')
      ? new URL(value)
      : new URL(value, `https://${ALLOWED_HOST}`);
  } catch {
    throw new BitbucketClientError('INVALID_URL', 'Invalid Bitbucket API URL.');
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== ALLOWED_HOST ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password
  ) {
    throw new BitbucketClientError('UNSAFE_URL', 'Only https://api.bitbucket.org URLs are allowed.');
  }

  if (!url.pathname.startsWith(ALLOWED_PREFIX)) {
    throw new BitbucketClientError('UNSAFE_URL', 'Bitbucket API requests must use the /2.0/ API.');
  }

  if (url.pathname.split('/').some(part => part === '..' || part === '.')) {
    throw new BitbucketClientError('UNSAFE_URL', 'Path traversal is not allowed in Bitbucket API URLs.');
  }

  if (value.startsWith('//') || value.includes('\\') || /%2f|%5c/i.test(url.pathname)) {
    throw new BitbucketClientError('UNSAFE_URL', 'Unsafe Bitbucket API URL form.');
  }

  return {
    relative: `${url.pathname}${url.search}`,
    absolute: url.toString(),
    url
  };
}


function assertNoWriteMethod(options) {
  const method = String(options?.method || 'GET').toUpperCase();
  if (method !== 'GET') throw new BitbucketWriteOperationError(method);
}


function validateContentType(response, expected) {
  if (!expected || expected === 'any') return;

  const contentType = String(headerValue(response, 'content-type') || '').toLowerCase();
  if (!contentType) return;

  if (expected === 'json') {
    if (!contentType.includes('json')) {
      throw new BitbucketClientError(
        'UNEXPECTED_CONTENT_TYPE',
        'Bitbucket returned a non-JSON response for a JSON endpoint.'
      );
    }
    return;
  }

  if (expected === 'text') {
    if (
      /text\/html/i.test(contentType) ||
      !/(text\/|json|javascript|ecmascript|xml|yaml|octet-stream|x-sh|x-diff)/i.test(contentType)
    ) {
      throw new BitbucketClientError(
        'UNEXPECTED_CONTENT_TYPE',
        'Bitbucket returned an unexpected content type for a source/diff response.'
      );
    }
  }
}


function statusError(status, response) {
  const code = Number(status);
  const retryAfter = headerValue(response, 'retry-after');

  if (code === 401) {
    return new BitbucketClientError(
      'AUTHORIZATION_EXPIRED',
      'Bitbucket authorization is required or has expired.',
      { status: code, retryable: false }
    );
  }
  if (code === 403) {
    return new BitbucketClientError(
      'REPOSITORY_ACCESS_DENIED',
      'You do not have access to this Bitbucket repository or resource.',
      { status: code, retryable: false }
    );
  }
  if (code === 404) {
    return new BitbucketClientError(
      'RESOURCE_NOT_FOUND',
      'The Bitbucket resource was not found or is no longer available.',
      { status: code, retryable: false }
    );
  }
  if (code === 429) {
    return new BitbucketClientError(
      'RATE_LIMITED',
      'Bitbucket rate limit exceeded; try again later.',
      { status: code, retryable: true, details: { retryAfter } }
    );
  }
  if (code >= 500) {
    return new BitbucketClientError(
      'PROVIDER_UNAVAILABLE',
      'Bitbucket is temporarily unavailable.',
      { status: code, retryable: true }
    );
  }
  return new BitbucketClientError(
    'PROVIDER_REQUEST_FAILED',
    `Bitbucket request failed (HTTP ${code}).`,
    { status: code, retryable: false }
  );
}


export class BitbucketClient {

  constructor({
    transport = null,
    authService = null,
    identity = null,
    baseUrl = 'https://api.bitbucket.org/2.0',
    budget = null,
    limits = {},
    sleep = null,
    now = Date.now,
    random = Math.random,
    logger = null
  } = {}) {

    this.transport = transport;
    this.authService = authService;
    this.identity = identity;
    this.baseUrl = baseUrl;
    this.limits = { ...CODE_INTELLIGENCE_LIMITS, ...limits };
    this.budget = budget || new RequestBudget(this.limits.maxApiRequests);
    this.sleep = sleep;
    this.now = now;
    this.random = random;
    this.logger = logger;
    this.lastPaginationComplete = true;
  }


  async resolveTransport() {
    if (this.transport) return this.transport;
    if (!this.authService || !this.identity) {
      throw new BitbucketClientError(
        'AUTHORIZATION_REQUIRED',
        'Connect Bitbucket to inspect repository code.',
        { status: 401 }
      );
    }
    const transport = await this.authService.getAuthorizedTransport(this.identity);
    return transport;
  }


  async requestRaw(pathOrUrl, {
    accept = 'application/json',
    expectedContentType = 'any',
    maxBytes = this.limits.maxResponseBytes,
    truncate = false,
    signal = null
  } = {}) {

    let target = validateRelativePathOrUrl(pathOrUrl);

    for (let redirect = 0; redirect <= this.limits.maxRedirects; redirect += 1) {

      const response = await requestWithResilience(
        async () => {
          this.budget.consume();
          const transport = await this.resolveTransport();
          return transport(target.relative, {
            method: 'GET',
            headers: { Accept: accept },
            signal
          });
        },
        {
          method: 'GET',
          timeoutMs: this.limits.timeoutMs,
          maxAttempts: this.limits.maxAttempts,
          baseDelayMs: 100,
          maxDelayMs: 1000,
          maxRetryAfterMs: 2000,
          maxElapsedMs: Math.max(6000, this.limits.timeoutMs * this.limits.maxAttempts + 1000),
          ...(this.sleep ? { sleep: this.sleep } : {}),
          now: this.now,
          random: this.random,
          signal
        }
      ).catch(error => {
        if (error instanceof BitbucketClientError) throw error;
        if (error?.code === 'REQUEST_TIMEOUT') {
          throw new BitbucketClientError('PROVIDER_TIMEOUT', 'Bitbucket request timed out.', { retryable: true });
        }
        if (error?.code === 'REQUEST_CANCELLED') {
          throw new BitbucketClientError('REQUEST_CANCELLED', 'Bitbucket request was cancelled.');
        }
        if (error?.nonRetryable) throw error;
        throw new BitbucketClientError('PROVIDER_UNAVAILABLE', 'Bitbucket could not be reached.');
      });

      const status = Number(response?.status);
      const location = headerValue(response, 'location');

      if ([301, 302, 303, 307, 308].includes(status)) {
        if (redirect === this.limits.maxRedirects) {
          throw new BitbucketClientError('TOO_MANY_REDIRECTS', 'Too many Bitbucket redirects.');
        }
        if (!location) {
          throw new BitbucketClientError('UNSAFE_REDIRECT', 'Bitbucket redirect has no validated destination.');
        }
        try {
          target = validateRelativePathOrUrl(new URL(location, target.absolute).toString());
        } catch (error) {
          if (error instanceof BitbucketClientError) throw error;
          throw new BitbucketClientError('UNSAFE_REDIRECT', 'Bitbucket redirect destination is not allowed.');
        }
        continue;
      }

      if (!response?.ok) {
        throw statusError(status, response);
      }

      validateContentType(response, expectedContentType);

      const declaredLength = Number(headerValue(response, 'content-length'));
      if (!truncate && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new BitbucketClientError('RESPONSE_TOO_LARGE', 'Bitbucket response exceeds the configured size limit.');
      }

      let text;
      try {
        text = await response.text();
      } catch {
        throw new BitbucketClientError('INVALID_PROVIDER_RESPONSE', 'Bitbucket returned an unreadable response.');
      }

      let truncated = false;
      let bytes = Buffer.byteLength(String(text || ''), 'utf8');

      if (bytes > maxBytes) {
        if (!truncate) {
          throw new BitbucketClientError('RESPONSE_TOO_LARGE', 'Bitbucket response exceeds the configured size limit.');
        }
        text = Buffer.from(String(text || ''), 'utf8').subarray(0, maxBytes).toString('utf8');
        truncated = true;
        bytes = Buffer.byteLength(text, 'utf8');
      }

      return {
        text: String(text || ''),
        bytes,
        truncated,
        contentType: headerValue(response, 'content-type'),
        status,
        url: target.relative
      };
    }

    throw new BitbucketClientError('TOO_MANY_REDIRECTS', 'Too many Bitbucket redirects.');
  }


  async requestJson(pathOrUrl, options = {}) {
    const raw = await this.requestRaw(pathOrUrl, {
      ...options,
      accept: 'application/json',
      expectedContentType: 'json'
    });
    try {
      return { data: JSON.parse(raw.text), raw };
    } catch {
      throw new BitbucketClientError('INVALID_PROVIDER_RESPONSE', 'Bitbucket returned invalid JSON.');
    }
  }


  async fetchPaginated(pathOrUrl, { maxPages = this.limits.maxPaginationPages, accept = 'application/json' } = {}) {
    const items = [];
    let next = pathOrUrl;
    let complete = true;
    let pages = 0;

    while (next && pages < maxPages) {
      const { data } = await this.requestJson(next, { accept });
      if (!Array.isArray(data?.values)) {
        throw new BitbucketClientError('INVALID_PROVIDER_RESPONSE', 'Bitbucket paginated response has no values array.');
      }
      items.push(...data.values);
      pages += 1;
      if (data.next) {
        try {
          next = validateRelativePathOrUrl(data.next).relative;
        } catch {
          throw new BitbucketClientError('UNSAFE_PAGINATION_URL', 'Bitbucket returned an unsafe pagination URL.');
        }
        if (pages >= maxPages) complete = false;
      } else {
        next = null;
      }
    }

    this.lastPaginationComplete = complete;
    return items;
  }


  repoPath(workspace, repository, suffix = '') {
    const ws = validateIdentifier(workspace, 'workspace');
    const repo = validateIdentifier(repository, 'repository slug');
    return `/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}${suffix}`;
  }


  async getCurrentUser() {
    const { data } = await this.requestJson('/2.0/user');
    return data;
  }


  async listUserWorkspaces({ maxPages = this.limits.maxPaginationPages } = {}) {
    return this.fetchPaginated('/2.0/user/workspaces', { maxPages });
  }


  async listWorkspaceRepositories(workspace, {
    query = null,
    role = null,
    maxPages = this.limits.maxPaginationPages
  } = {}) {
    const ws = validateIdentifier(workspace, 'workspace');
    if (role !== null && !['member', 'contributor', 'owner', 'admin'].includes(role)) {
      throw new BitbucketClientError('INVALID_QUERY', 'Invalid Bitbucket repository role.');
    }
    const querySuffix = buildQuery({ q: query, role });
    return this.fetchPaginated(
      `/2.0/repositories/${encodeURIComponent(ws)}${querySuffix}`,
      { maxPages }
    );
  }


  async getRepository(workspace, repository) {
    const { data } = await this.requestJson(this.repoPath(workspace, repository));
    return data;
  }


  async listPullRequests(workspace, repository, {
    states = ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
    query = null,
    maxPages = this.limits.maxPaginationPages
  } = {}) {
    const allowedStates = ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'];
    const stateList = (Array.isArray(states) ? states : [states])
      .map(state => String(state || '').toUpperCase())
      .filter(Boolean);
    if (stateList.some(state => !allowedStates.includes(state))) {
      throw new BitbucketClientError('INVALID_QUERY', 'Invalid Bitbucket pull request state.');
    }
    const suffix = `/pullrequests${buildQuery({ state: stateList, q: query })}`;
    return this.fetchPaginated(this.repoPath(workspace, repository, suffix), { maxPages });
  }


  async getPullRequest(workspace, repository, pullRequestId) {
    const id = validatePullRequestId(pullRequestId);
    const { data } = await this.requestJson(this.repoPath(workspace, repository, `/pullrequests/${id}`));
    return data;
  }


  async listPullRequestCommits(workspace, repository, pullRequestId) {
    const id = validatePullRequestId(pullRequestId);
    return this.fetchPaginated(this.repoPath(workspace, repository, `/pullrequests/${id}/commits`));
  }


  async getPullRequestDiff(workspace, repository, pullRequestId) {
    const id = validatePullRequestId(pullRequestId);
    const raw = await this.requestRaw(
      this.repoPath(workspace, repository, `/pullrequests/${id}/diff`),
      {
        accept: 'text/plain',
        expectedContentType: 'text',
        maxBytes: this.limits.maxDiffBytes,
        truncate: true
      }
    );
    return { text: raw.text, truncated: raw.truncated, bytes: raw.bytes };
  }


  async getPullRequestDiffStat(workspace, repository, pullRequestId) {
    const id = validatePullRequestId(pullRequestId);
    return this.fetchPaginated(this.repoPath(workspace, repository, `/pullrequests/${id}/diffstat`));
  }


  async getPullRequestStatuses(workspace, repository, pullRequestId) {
    const id = validatePullRequestId(pullRequestId);
    return this.fetchPaginated(this.repoPath(workspace, repository, `/pullrequests/${id}/statuses`));
  }


  async getCommit(workspace, repository, commitHash) {
    const commit = validateCommitHash(commitHash);
    const { data } = await this.requestJson(this.repoPath(workspace, repository, `/commit/${commit}`));
    return data;
  }


  async getBranch(workspace, repository, branchName) {
    const branch = validateBranchName(branchName);
    const { data } = await this.requestJson(
      this.repoPath(workspace, repository, `/refs/branches/${encodePathSegments(branch)}`)
    );
    return data;
  }


  async listBranches(workspace, repository, {
    query = null,
    maxPages = this.limits.maxPaginationPages
  } = {}) {
    const suffix = `/refs/branches${buildQuery({ q: query })}`;
    return this.fetchPaginated(this.repoPath(workspace, repository, suffix), { maxPages });
  }


  async listCommits(workspace, repository, {
    include = null,
    maxPages = this.limits.maxPaginationPages
  } = {}) {
    let includeValue = null;
    if (include !== null && include !== undefined && include !== '') {
      const text = String(include).trim();
      includeValue = COMMIT_PATTERN.test(text)
        ? validateCommitHash(text)
        : validateBranchName(text);
    }
    const suffix = `/commits${buildQuery({ include: includeValue })}`;
    return this.fetchPaginated(this.repoPath(workspace, repository, suffix), { maxPages });
  }


  async getRepositoryFile(workspace, repository, commitHash, filePath, options = {}) {
    const commit = validateCommitHash(commitHash);
    const path = normalizeRepoPath(filePath);
    if (!path) {
      throw new BitbucketClientError('INVALID_FILE_PATH', 'Repository file path is invalid.');
    }
    const raw = await this.requestRaw(
      this.repoPath(workspace, repository, `/src/${commit}/${encodePathSegments(path)}`),
      {
        accept: 'text/plain',
        expectedContentType: 'text',
        maxBytes: options.maxBytes ?? this.limits.maxFileBytes,
        truncate: false
      }
    );
    return {
      path,
      commitHash: commit,
      text: raw.text,
      bytes: raw.bytes,
      contentType: raw.contentType
    };
  }


  async listRepositoryDirectory(workspace, repository, commitHash, directoryPath = '') {
    const commit = validateCommitHash(commitHash);
    let suffix = `/src/${commit}/`;

    if (directoryPath) {
      const path = normalizeRepoPath(directoryPath, { allowDirectory: true });
      if (!path) throw new BitbucketClientError('INVALID_FILE_PATH', 'Repository directory path is invalid.');
      suffix += `${encodePathSegments(path)}/`;
    }

    return this.fetchPaginated(this.repoPath(workspace, repository, suffix));
  }


  async listFileHistory(workspace, repository, commitHash, filePath) {
    const commit = validateCommitHash(commitHash);
    const path = normalizeRepoPath(filePath);
    if (!path) throw new BitbucketClientError('INVALID_FILE_PATH', 'Repository file path is invalid.');
    return this.fetchPaginated(
      this.repoPath(workspace, repository, `/filehistory/${commit}/${encodePathSegments(path)}`)
    );
  }


  // Defense in depth for any future caller that tries a write method.
  async request(pathOrUrl, options = {}) {
    assertNoWriteMethod(options);
    return this.requestRaw(pathOrUrl, {
      accept: options.headers?.Accept || 'application/json',
      expectedContentType: options.expectedContentType || 'any'
    });
  }
}
