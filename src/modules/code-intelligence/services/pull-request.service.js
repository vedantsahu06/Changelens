/**
 * Collects repository, pull request, commit and changed-file metadata for
 * one authorized Bitbucket association. All calls go through BitbucketClient
 * (read-only, user-authorized) and bounded budgets.
 */

import { createHash } from 'node:crypto';

import {
  createFileId,
  repositoryKey
} from '../contracts/code-context.contract.js';
import { normalizeRepoPath, isExcludedPath, isSensitivePath, languageForPath } from '../utils/path-validation.js';
import { parseUnifiedDiff } from './diff-parser.service.js';


const COMMIT_HASH_PATTERN = /^[0-9a-fA-F]{7,40}$/;


function hashId(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}


function normalizeRepositoryRecord(repository, fallback = {}) {
  const fullName = repository?.full_name || repository?.fullName || null;
  const [fullWorkspace, fullSlug] = String(fullName || '').split('/');

  const workspace = fullWorkspace ||
    repository?.workspace?.slug ||
    repository?.workspace?.name ||
    fallback.workspace ||
    null;
  const repositorySlug = fullSlug ||
    repository?.slug ||
    repository?.name ||
    fallback.repositorySlug ||
    null;
  const uuid = repository?.uuid || null;

  return {
    id: repositoryKey({
      sourceRepositoryId: fallback.sourceRepositoryId || uuid,
      uuid,
      workspace,
      repositorySlug
    }),
    sourceRepositoryId: fallback.sourceRepositoryId || null,
    provider: 'bitbucket',
    uuid,
    workspace,
    repositorySlug,
    slug: repositorySlug,
    name: repository?.name || repositorySlug,
    fullName: fullName || (workspace && repositorySlug ? `${workspace}/${repositorySlug}` : null),
    isPrivate: typeof repository?.is_private === 'boolean' ? repository.is_private : null,
    mainBranch: repository?.mainbranch?.name || null,
    defaultCommitHash: null,
    metadataStatus: repository ? 'collected' : 'identifier-only'
  };
}


function normalizeChangeType(value) {
  const text = String(value || '').toUpperCase();
  if (['ADDED', 'MODIFIED', 'DELETED', 'RENAMED', 'COPIED', 'BINARY'].includes(text)) return text;
  if (text === 'REMOVED') return 'DELETED';
  return 'UNKNOWN';
}


function normalizePullRequest(pr, association, destinationRepository, sourceRepository) {
  return {
    id: association.sourcePullRequestId || `bitbucket:${destinationRepository.id}:${association.pullRequestId || pr.id}`,
    sourcePullRequestId: association.sourcePullRequestId || null,
    provider: 'bitbucket',
    repositoryId: destinationRepository.id,
    sourceRepositoryId: sourceRepository.id,
    workspace: destinationRepository.workspace,
    repositorySlug: destinationRepository.repositorySlug,
    sourceWorkspace: sourceRepository.workspace,
    sourceRepositorySlug: sourceRepository.repositorySlug,
    pullRequestId: Number(pr.id || association.pullRequestId),
    title: pr.title || null,
    state: pr.state || association.status || null,
    status: pr.state || association.status || null,
    draft: Boolean(pr.draft),
    url: association.url || pr.links?.html?.href || null,
    sourceBranch: pr.source?.branch?.name || null,
    destinationBranch: pr.destination?.branch?.name || null,
    sourceCommit: pr.source?.commit?.hash || null,
    destinationCommit: pr.destination?.commit?.hash || null,
    mergeCommit: pr.merge_commit?.hash || null,
    createdOn: pr.created_on || null,
    updatedOn: pr.updated_on || null,
    linkedIssues: association.linkedIssues || [],
    associationType: association.associationType || 'EXPLICIT_PR_LINK',
    fork: sourceRepository.id !== destinationRepository.id
  };
}


function normalizeCommits(commits) {
  return (commits || []).map(commit => ({
    hash: commit?.hash || null,
    message: typeof commit?.message === 'string' ? commit.message.slice(0, 500) : null,
    date: commit?.date || null,
    author: commit?.author?.user?.display_name || commit?.author?.raw || null
  })).filter(commit => commit.hash);
}


function mergeChangedFiles(parsedFiles, diffStat, {
  repositoryId,
  commitHash,
  pullRequestId,
  limits
}) {

  const statsByPath = new Map();

  for (const stat of diffStat || []) {
    const path = stat?.new?.path || stat?.old?.path || stat?.path;
    if (!path) continue;
    statsByPath.set(path, stat);
  }

  const warnings = [];
  const files = [];
  const seen = new Set();

  const addFile = (parsed, stat) => {
    const rawPath = parsed ? (parsed.newPath || parsed.oldPath) : (stat?.new?.path || stat?.old?.path || stat?.path);
    const normalized = normalizeRepoPath(rawPath);
    if (!normalized) {
      warnings.push({ code: 'INVALID_FILE_PATH', message: 'A changed file path was invalid and skipped.' });
      return;
    }
    if (isExcludedPath(normalized) || isSensitivePath(normalized)) {
      warnings.push({
        code: 'SENSITIVE_OR_EXCLUDED_FILE_SKIPPED',
        message: `A sensitive/excluded changed file was not analysed (${normalized.split('/').pop()}).`
      });
      return;
    }
    if (seen.has(normalized)) return;
    seen.add(normalized);

    const changeType = normalizeChangeType(
      parsed?.changeType ||
      (stat?.status === 'removed' ? 'DELETED' : stat?.status === 'added' ? 'ADDED' : stat?.status === 'modified' ? 'MODIFIED' : 'UNKNOWN')
    );

    const additions = Number(parsed?.additions ?? stat?.lines_added ?? 0) || 0;
    const deletions = Number(parsed?.deletions ?? stat?.lines_removed ?? 0) || 0;

    files.push({
      id: createFileId(repositoryId, commitHash, normalized),
      repositoryId,
      commitHash,
      pullRequestId: pullRequestId || null,
      path: normalized,
      oldPath: parsed?.oldPath || stat?.old?.path || null,
      changeType,
      additions,
      deletions,
      binary: Boolean(parsed?.binary || stat?.binary),
      language: languageForPath(normalized),
      testFile: /(^|\/)(?:__tests__|tests?|spec)\//.test(normalized) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized),
      hunks: parsed?.hunks || [],
      truncated: Boolean(parsed?.truncated)
    });
  };

  for (const parsed of parsedFiles || []) {
    addFile(parsed, statsByPath.get(parsed.newPath || parsed.oldPath));
    statsByPath.delete(parsed.newPath || parsed.oldPath);
  }
  for (const stat of statsByPath.values()) {
    addFile(null, stat);
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  let truncated = false;
  let limited = files;
  if (files.length > limits.maxChangedFiles) {
    truncated = true;
    limited = files.slice(0, limits.maxChangedFiles);
    warnings.push({
      code: 'FILE_LIMIT_REACHED',
      message: `Only the first ${limits.maxChangedFiles} changed files were analysed.`
    });
  }

  return { files: limited, warnings, truncated };
}


export class PullRequestService {

  constructor({ client, limits = {} } = {}) {
    this.client = client;
    this.limits = limits;
  }


  async collectBitbucketPullRequest(association, { issueKey, limits = this.limits, client = this.client } = {}) {

    if (!client) throw new Error('Bitbucket client is required.');
    const bitbucket = client;

    const destinationRepositoryRaw = await bitbucket.getRepository(
      association.workspace,
      association.repositorySlug
    );

    const destinationRepository = normalizeRepositoryRecord(destinationRepositoryRaw, association);

    const pullRequestRaw = await bitbucket.getPullRequest(
      association.workspace,
      association.repositorySlug,
      association.pullRequestId
    );

    // A PR may come from a fork. The PR diff endpoints live on the
    // destination repo, while source files at source.commit are read from
    // the source repository coords returned by the PR.
    const sourceRepoFromPr = pullRequestRaw?.source?.repository || null;
    const sourceRepository = sourceRepoFromPr
      ? normalizeRepositoryRecord(sourceRepoFromPr, {
          workspace: destinationRepository.workspace,
          repositorySlug: destinationRepository.repositorySlug
        })
      : destinationRepository;

    const pullRequest = normalizePullRequest(
      pullRequestRaw,
      { ...association, linkedIssues: association.linkedIssues || [] },
      destinationRepository,
      sourceRepository
    );

    const warnings = [];

    let commits = [];
    try {
      commits = normalizeCommits(
        await bitbucket.listPullRequestCommits(
          association.workspace,
          association.repositorySlug,
          association.pullRequestId
        )
      );
    } catch (error) {
      if (['AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED', 'RATE_LIMITED', 'PROVIDER_TIMEOUT'].includes(error?.code)) {
        throw error;
      }
      warnings.push({ code: 'COMMITS_UNAVAILABLE', message: 'Pull request commit metadata could not be collected.' });
    }

    let diffStat = [];
    try {
      diffStat = await bitbucket.getPullRequestDiffStat(
        association.workspace,
        association.repositorySlug,
        association.pullRequestId
      );
    } catch (error) {
      if (['AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED', 'RATE_LIMITED', 'PROVIDER_TIMEOUT'].includes(error?.code)) {
        throw error;
      }
      warnings.push({ code: 'DIFFSTAT_UNAVAILABLE', message: 'Pull request diffstat could not be collected.' });
    }

    let parsedDiff;
    try {
      const diff = await bitbucket.getPullRequestDiff(
        association.workspace,
        association.repositorySlug,
        association.pullRequestId
      );
      parsedDiff = parseUnifiedDiff(diff.text, {
        maxBytes: limits.maxDiffBytes,
        truncated: diff.truncated
      });
    } catch (error) {
      if (['AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED', 'RATE_LIMITED', 'PROVIDER_TIMEOUT', 'REQUEST_BUDGET_EXHAUSTED'].includes(error?.code)) {
        throw error;
      }
      warnings.push({ code: 'DIFF_UNAVAILABLE', message: 'Pull request diff could not be collected; using diffstat metadata only.' });
      parsedDiff = { files: [], truncated: false, warnings: [] };
    }

    warnings.push(...(parsedDiff.warnings || []));

    const merged = mergeChangedFiles(parsedDiff.files, diffStat, {
      repositoryId: sourceRepository.id,
      commitHash: pullRequest.sourceCommit,
      pullRequestId: pullRequest.id,
      limits
    });

    warnings.push(...merged.warnings);

    return {
      repositories: sourceRepository.id === destinationRepository.id
        ? [destinationRepository]
        : [destinationRepository, sourceRepository],
      pullRequest,
      commits,
      changedFiles: merged.files,
      truncated: Boolean(parsedDiff.truncated || merged.truncated),
      warnings,
      retrievedAt: new Date().toISOString()
    };
  }


  async resolveUserRepositoryAssociation(association, { client = this.client } = {}) {

    if (!client) throw new Error('Bitbucket client is required.');

    const repositoryRaw = await client.getRepository(
      association.workspace,
      association.repositorySlug
    );
    const repository = normalizeRepositoryRecord(repositoryRaw, association);

    let commitHash;

    if (COMMIT_HASH_PATTERN.test(association.selectedRef)) {
      commitHash = association.selectedRef.toLowerCase();
    } else {
      const branch = await client.getBranch(
        association.workspace,
        association.repositorySlug,
        association.selectedRef
      );
      commitHash = branch?.target?.hash || null;
    }

    if (!commitHash || !COMMIT_HASH_PATTERN.test(commitHash)) {
      throw new Error('Repository reference could not be resolved to an immutable commit.');
    }

    repository.defaultCommitHash = commitHash.toLowerCase();

    return {
      repository,
      commitHash: commitHash.toLowerCase(),
      selectedRef: association.selectedRef,
      associationType: association.associationType || 'USER_CONFIGURED',
      warnings: []
    };
  }
}


export { normalizeRepositoryRecord, normalizePullRequest, mergeChangedFiles, hashId };
