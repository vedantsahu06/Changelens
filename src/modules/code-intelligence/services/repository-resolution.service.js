/**
 * Repository and pull request association resolution.
 *
 * Existing M0 development context provides linked pull request metadata from
 * Jira/Teamwork Graph. Only strict Bitbucket Cloud PR URLs are accepted by
 * this service; GitHub/GitLab links are deliberately ignored by the
 * Bitbucket adapter. Repository UUIDs from Teamwork Graph are never silently
 * treated as repository slugs.
 */

import { normalizeRepoPath } from '../utils/path-validation.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;
const SLUG_PATTERN = /^[A-Za-z0-9_.-]+$/;
const UUID_PATTERN = /\{[0-9a-fA-F-]{16,64}\}/;


function decodeSegment(segment) {
  if (!segment || segment.includes('%2f') || segment.includes('%5c') || segment.includes('%2e')) {
    return null;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}


function validSlug(value, allowDot = false) {
  if (typeof value !== 'string' || !value || value.length > 100) return false;
  if (!allowDot && value.startsWith('.')) return false;
  if (value === '.' || value === '..') return false;
  return SLUG_PATTERN.test(value);
}


/**
 * Strictly parses a Bitbucket Cloud pull request URL.
 * Returns null for invalid, deceptive or non-Bitbucket URLs.
 */
export function parseBitbucketPullRequestUrl(value) {

  if (typeof value !== 'string' || !value.trim() || value.length > 2000) return null;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (
    url.protocol !== 'https:' ||
    !['bitbucket.org', 'www.bitbucket.org'].includes(url.hostname) ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password ||
    url.hash
  ) {
    return null;
  }

  const rawSegments = url.pathname.split('/').filter(Boolean);
  if (rawSegments.length < 4) return null;

  const [workspaceRaw, repoRaw, kind, idRaw, ...rest] = rawSegments;
  if (kind !== 'pull-requests') return null;
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== 'overview')) return null;

  const workspace = decodeSegment(workspaceRaw);
  const repositorySlug = decodeSegment(repoRaw);
  const idText = decodeSegment(idRaw);

  if (!validSlug(workspace) || !validSlug(repositorySlug)) return null;
  if (!idText || !/^[1-9][0-9]{0,14}$/.test(idText)) return null;

  return {
    provider: 'bitbucket',
    workspace,
    repositorySlug,
    pullRequestId: Number(idText)
  };
}


export function normalizeUserRepositoryAssociation(input) {

  const issueKey = typeof input?.issueKey === 'string' ? input.issueKey.trim().toUpperCase() : null;
  const workspace = typeof input?.workspace === 'string' ? input.workspace.trim() : null;
  const repositorySlug = typeof input?.repositorySlug === 'string'
    ? input.repositorySlug.trim()
    : typeof input?.repository === 'string'
      ? input.repository.trim()
      : null;
  const selectedRef = typeof input?.selectedRef === 'string' ? input.selectedRef.trim() : null;
  const repositoryUuid = typeof input?.repositoryUuid === 'string' && UUID_PATTERN.test(input.repositoryUuid)
    ? input.repositoryUuid
    : null;

  if (!issueKey || !ISSUE_KEY_PATTERN.test(issueKey)) return null;
  if (!validSlug(workspace) || !validSlug(repositorySlug)) return null;
  if (!selectedRef || selectedRef.length > 255 || selectedRef.includes('\\') || selectedRef.includes('\0')) return null;
  if (selectedRef.split('/').some(part => !part || part === '.' || part === '..')) return null;

  return {
    issueKey,
    repositoryUuid,
    workspace,
    repositorySlug,
    selectedRef,
    associationType: 'USER_CONFIGURED'
  };
}


export class RepositoryResolutionService {

  resolve({ developmentContext, userAssociations = [], issueKey }) {

    const associations = [];
    const ignored = [];
    const warnings = [];
    const seen = new Set();

    for (const pr of developmentContext?.pullRequests || []) {
      const parsed = parseBitbucketPullRequestUrl(pr?.url);

      if (!parsed) {
        ignored.push({
          id: pr?.id || null,
          reason: 'NOT_A_BITBUCKET_PULL_REQUEST_URL'
        });
        continue;
      }

      const key = `${parsed.workspace.toLowerCase()}/${parsed.repositorySlug.toLowerCase()}/${parsed.pullRequestId}`;
      const existing = associations.find(item =>
        item.associationType === 'EXPLICIT_PR_LINK' &&
        `${item.workspace.toLowerCase()}/${item.repositorySlug.toLowerCase()}/${item.pullRequestId}` === key
      );

      if (existing) {
        existing.linkedIssues = [...new Set([...(existing.linkedIssues || []), ...(pr.linkedIssues || [])])];
        continue;
      }

      if (seen.has(key)) continue;
      seen.add(key);

      associations.push({
        ...parsed,
        associationType: 'EXPLICIT_PR_LINK',
        sourcePullRequestId: pr.id || null,
        sourceRepositoryId: pr.repositoryId || null,
        title: pr.title || null,
        status: pr.status || pr.state || null,
        url: pr.url,
        linkedIssues: Array.isArray(pr.linkedIssues) ? [...new Set(pr.linkedIssues)] : [],
        providerName: pr.provider?.name || null
      });
    }

    const manualSeen = new Set();

    for (const raw of userAssociations || []) {
      const normalized = normalizeUserRepositoryAssociation({
        ...raw,
        issueKey: raw?.issueKey || issueKey
      });

      if (!normalized) {
        warnings.push({
          code: 'INVALID_REPOSITORY_ASSOCIATION',
          message: 'A repository association is invalid and was ignored.'
        });
        continue;
      }

      if (issueKey && normalized.issueKey !== String(issueKey).toUpperCase()) {
        warnings.push({
          code: 'REPOSITORY_ASSOCIATION_ISSUE_MISMATCH',
          message: 'A repository association belongs to another issue and was ignored.'
        });
        continue;
      }

      const key = `${normalized.workspace.toLowerCase()}/${normalized.repositorySlug.toLowerCase()}`;
      if (manualSeen.has(key)) continue;
      manualSeen.add(key);

      associations.push({
        ...normalized,
        provider: 'bitbucket'
      });
    }

    return { associations, ignored, warnings };
  }
}

export function associationRepository(association) {
  return {
    workspace: association.workspace,
    repositorySlug: association.repositorySlug
  };
}

export { normalizeRepoPath };
