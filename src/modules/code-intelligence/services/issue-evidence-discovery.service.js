/**
 * Jira issue key -> Bitbucket repository/PR/commit discovery.
 *
 * M0 already provides explicit Bitbucket PR links from Jira's development
 * context and optional user-configured repository associations. This service
 * adds bounded automatic discovery so an issue can still be traced to code
 * when the Jira issue key appears in a Bitbucket pull request title,
 * description or branch, a branch name, or a commit message.
 *
 * All calls are read-only GETs through the existing BitbucketClient and the
 * configured per-user Forge provider. Provider errors are never converted to
 * fabricated empty results; terminal failures are re-thrown so the caller can
 * report the exact safe reason, and per-repository search failures become
 * explicit warnings.
 */

import { CODE_INTELLIGENCE_LIMITS } from '../config/code-intelligence.config.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;
const COMMIT_HASH_PATTERN = /^[0-9a-fA-F]{7,40}$/;
const TERMINAL_CODES = new Set([
  'AUTHORIZATION_EXPIRED',
  'REPOSITORY_ACCESS_DENIED',
  'RATE_LIMITED',
  'REQUEST_BUDGET_EXHAUSTED',
  'PROVIDER_TIMEOUT'
]);


function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


/**
 * Returns true when `text` mentions the exact issue key as a standalone token
 * (case-insensitive). `PLAT-33571` must not match `PLAT-335710`.
 */
export function matchesIssueKey(text, issueKey) {
  if (typeof text !== 'string' || !ISSUE_KEY_PATTERN.test(String(issueKey || ''))) {
    return false;
  }
  const pattern = new RegExp(
    `(^|[^A-Za-z0-9])${escapeRegExp(String(issueKey).toUpperCase())}(?=$|[^A-Za-z0-9])`,
    'i'
  );
  return pattern.test(text);
}


function normalizeRepository(record, fallbackWorkspace = null) {
  const fullName = record?.full_name || record?.fullName || null;
  const [fullWorkspace, fullSlug] = String(fullName || '').split('/');
  const workspace = fullWorkspace ||
    record?.workspace?.slug ||
    record?.workspace?.name ||
    fallbackWorkspace ||
    null;
  const repositorySlug = fullSlug ||
    record?.slug ||
    record?.name ||
    null;

  if (!workspace || !repositorySlug) return null;

  return {
    workspace,
    repositorySlug,
    name: record?.name || repositorySlug,
    fullName: fullName || `${workspace}/${repositorySlug}`,
    uuid: record?.uuid || null,
    mainBranch: record?.mainbranch?.name || record?.main_branch || null
  };
}


function repositoryKey(workspace, repositorySlug) {
  return `${String(workspace).toLowerCase()}/${String(repositorySlug).toLowerCase()}`;
}


function isTerminalError(error) {
  return error instanceof Error && TERMINAL_CODES.has(error.code);
}


export class IssueEvidenceDiscoveryService {

  constructor({ limits = {} } = {}) {
    this.limits = { ...CODE_INTELLIGENCE_LIMITS, ...limits };
  }


  async discover({
    client,
    issueKey,
    associations = [],
    limits = {}
  } = {}) {

    const effectiveLimits = { ...this.limits, ...limits };
    const normalizedIssueKey = String(issueKey || '').trim().toUpperCase();
    const result = {
      repositoriesSearched: 0,
      discoveredRepositories: [],
      prAssociations: [],
      commitMatches: [],
      warnings: []
    };

    if (
      !client ||
      !ISSUE_KEY_PATTERN.test(normalizedIssueKey) ||
      typeof client.listPullRequests !== 'function'
    ) {
      return result;
    }

    const addWarning = (code, message) => {
      if (!result.warnings.some(item => item.code === code)) {
        result.warnings.push({ code, message });
      }
    };

    const searchable = new Map();
    const existingPullRequestKeys = new Set();

    for (const association of associations) {
      if (!association?.workspace || !association?.repositorySlug) continue;
      const key = repositoryKey(association.workspace, association.repositorySlug);
      if (!searchable.has(key)) {
        searchable.set(key, {
          workspace: association.workspace,
          repositorySlug: association.repositorySlug,
          mainBranch: null,
          discovered: false
        });
      }
      if (association.pullRequestId && association.pullRequestId > 0) {
        existingPullRequestKeys.add(`${key}/${Number(association.pullRequestId)}`);
      }
    }

    // When the issue has no explicit PR link or user association yet, inspect
    // the acting user's accessible Workspaces and repositories. This is
    // bounded and never uses app-level/shared credentials.
    if (
      searchable.size === 0 &&
      typeof client.listUserWorkspaces === 'function' &&
      typeof client.listWorkspaceRepositories === 'function'
    ) {
      try {
        const workspaces = await client.listUserWorkspaces({
          maxPages: effectiveLimits.maxPaginationPages
        });
        if (client.lastPaginationComplete === false) {
          addWarning(
            'DISCOVERY_RESULTS_TRUNCATED',
            'Additional Bitbucket workspaces exist beyond the discovery pagination limit.'
          );
        }

        for (const workspaceRecord of workspaces || []) {
          if (searchable.size >= effectiveLimits.maxDiscoveryRepositories) {
            addWarning(
              'DISCOVERY_RESULTS_TRUNCATED',
              'Additional Bitbucket repositories were skipped because the discovery repository limit was reached.'
            );
            break;
          }
          const workspace = workspaceRecord?.slug ||
            workspaceRecord?.workspace?.slug ||
            workspaceRecord?.workspace?.name ||
            workspaceRecord?.name ||
            null;
          if (!workspace) continue;

          const repositories = await client.listWorkspaceRepositories(workspace, {
            maxPages: effectiveLimits.maxPaginationPages
          });
          if (client.lastPaginationComplete === false) {
            addWarning(
              'DISCOVERY_RESULTS_TRUNCATED',
              'Additional Bitbucket repositories exist beyond the discovery pagination limit.'
            );
          }

          for (const repositoryRecord of repositories || []) {
            if (searchable.size >= effectiveLimits.maxDiscoveryRepositories) {
              addWarning(
                'DISCOVERY_RESULTS_TRUNCATED',
                'Additional Bitbucket repositories were skipped because the discovery repository limit was reached.'
              );
              break;
            }
            const repository = normalizeRepository(repositoryRecord, workspace);
            if (!repository) continue;
            const key = repositoryKey(repository.workspace, repository.repositorySlug);
            if (searchable.has(key)) continue;
            searchable.set(key, {
              ...repository,
              discovered: true
            });
            result.discoveredRepositories.push(repository);
          }
        }
      } catch (error) {
        if (isTerminalError(error)) throw error;
        addWarning(
          error?.code || 'REPOSITORY_DISCOVERY_FAILED',
          'Accessible Bitbucket repositories could not be discovered.'
        );
      }
    }

    const repositories = [...searchable.values()]
      .slice(0, effectiveLimits.maxDiscoveryRepositories);

    for (const repository of repositories) {
      result.repositoriesSearched += 1;
      const workspace = repository.workspace;
      const repositorySlug = repository.repositorySlug;
      const baseKey = repositoryKey(workspace, repositorySlug);

      // 1. Pull requests: title, description and source/destination branch.
      try {
        const pullRequests = await client.listPullRequests(workspace, repositorySlug, {
          states: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
          maxPages: effectiveLimits.maxPaginationPages
        });
        if (client.lastPaginationComplete === false) {
          addWarning(
            'DISCOVERY_RESULTS_TRUNCATED',
            'Additional Bitbucket pull requests exist beyond the discovery pagination limit.'
          );
        }

        for (const pullRequest of pullRequests || []) {
          const searchableText = [
            pullRequest?.title,
            pullRequest?.description,
            pullRequest?.reason,
            pullRequest?.summary?.raw,
            pullRequest?.source?.branch?.name,
            pullRequest?.destination?.branch?.name
          ].filter(Boolean).join(' ');

          if (!matchesIssueKey(searchableText, normalizedIssueKey)) continue;

          const pullRequestId = Number(pullRequest?.id);
          if (!Number.isInteger(pullRequestId) || pullRequestId <= 0) continue;
          const prKey = `${baseKey}/${pullRequestId}`;
          if (existingPullRequestKeys.has(prKey)) continue;
          if (result.prAssociations.length >= effectiveLimits.maxDiscoveryPullRequests) {
            addWarning(
              'DISCOVERY_RESULTS_TRUNCATED',
              'Additional matching Bitbucket pull requests were skipped because the discovery limit was reached.'
            );
            break;
          }
          existingPullRequestKeys.add(prKey);

          result.prAssociations.push({
            provider: 'bitbucket',
            workspace,
            repositorySlug,
            pullRequestId,
            associationType: 'ISSUE_KEY_PR_MATCH',
            title: pullRequest?.title || null,
            status: pullRequest?.state || null,
            url: pullRequest?.links?.html?.href || null,
            linkedIssues: [normalizedIssueKey],
            matchedIn: 'pull_request'
          });
        }
      } catch (error) {
        if (isTerminalError(error)) throw error;
        addWarning(
          error?.code || 'PULL_REQUEST_SEARCH_FAILED',
          'Bitbucket pull requests could not be searched for the issue key.'
        );
      }

      // 2. Branches whose name contains the issue key.
      if (typeof client.listBranches === 'function') {
        try {
          const branches = await client.listBranches(workspace, repositorySlug, {
            query: `name ~ "${normalizedIssueKey}"`,
            maxPages: effectiveLimits.maxPaginationPages
          });
          if (client.lastPaginationComplete === false) {
            addWarning(
              'DISCOVERY_RESULTS_TRUNCATED',
              'Additional Bitbucket branches exist beyond the discovery pagination limit.'
            );
          }

          for (const branch of branches || []) {
            const branchName = branch?.name;
            if (!matchesIssueKey(branchName, normalizedIssueKey)) continue;
            const hash = branch?.target?.hash || null;
            if (!hash || !COMMIT_HASH_PATTERN.test(hash)) continue;
            const matchKey = `${baseKey}/${hash.toLowerCase()}`;
            if (result.commitMatches.some(item =>
              `${repositoryKey(item.workspace, item.repositorySlug)}/${item.commitHash}` === matchKey
            )) continue;
            if (result.commitMatches.length >= effectiveLimits.maxDiscoveryCommitMatches) {
              addWarning(
                'DISCOVERY_RESULTS_TRUNCATED',
                'Additional matching Bitbucket branches/commits were skipped because the discovery limit was reached.'
              );
              break;
            }

            result.commitMatches.push({
              provider: 'bitbucket',
              workspace,
              repositorySlug,
              selectedRef: branchName,
              commitHash: hash.toLowerCase(),
              associationType: 'ISSUE_KEY_BRANCH_MATCH',
              matchedIn: 'branch',
              branchName,
              message: null
            });
          }
        } catch (error) {
          if (isTerminalError(error)) throw error;
          addWarning(
            error?.code || 'BRANCH_SEARCH_FAILED',
            'Bitbucket branches could not be searched for the issue key.'
          );
        }
      }

      // 3. Commits whose message contains the issue key (bounded pages).
      if (typeof client.listCommits === 'function') {
        try {
          const commits = await client.listCommits(workspace, repositorySlug, {
            include: repository.mainBranch || null,
            maxPages: effectiveLimits.maxPaginationPages
          });
          if (client.lastPaginationComplete === false) {
            addWarning(
              'DISCOVERY_RESULTS_TRUNCATED',
              'Additional Bitbucket commits exist beyond the discovery pagination limit.'
            );
          }

          for (const commit of commits || []) {
            if (!matchesIssueKey(commit?.message, normalizedIssueKey)) continue;
            const hash = commit?.hash || null;
            if (!hash || !COMMIT_HASH_PATTERN.test(hash)) continue;
            const normalizedHash = hash.toLowerCase();
            const matchKey = `${baseKey}/${normalizedHash}`;
            if (result.commitMatches.some(item =>
              `${repositoryKey(item.workspace, item.repositorySlug)}/${item.commitHash}` === matchKey
            )) continue;
            if (result.commitMatches.length >= effectiveLimits.maxDiscoveryCommitMatches) {
              addWarning(
                'DISCOVERY_RESULTS_TRUNCATED',
                'Additional matching Bitbucket branches/commits were skipped because the discovery limit was reached.'
              );
              break;
            }

            result.commitMatches.push({
              provider: 'bitbucket',
              workspace,
              repositorySlug,
              selectedRef: normalizedHash,
              commitHash: normalizedHash,
              associationType: 'ISSUE_KEY_COMMIT_MATCH',
              matchedIn: 'commit',
              message: typeof commit?.message === 'string' ? commit.message.slice(0, 500) : null,
              author: commit?.author?.user?.display_name || commit?.author?.raw || null,
              date: commit?.date || null
            });
          }
        } catch (error) {
          if (isTerminalError(error)) throw error;
          addWarning(
            error?.code || 'COMMIT_SEARCH_FAILED',
            'Bitbucket commits could not be searched for the issue key.'
          );
        }
      }
    }

    return result;
  }
}
