import { mapWithConcurrency } from '../utils/concurrency.js';

export class DevelopmentContextService {
  constructor({ issueGraphAdapter }) {
    this.issueGraphAdapter = issueGraphAdapter;
  }

  async collect({
    jiraContext,
    issueGraph,
    traversal,
    cloudId,
    maxIssues = 10,
    concurrency = 3
  }) {
    const retrievedAt = new Date().toISOString();

    const warnings = [];
    const pullRequests = new Map();
    const repositories = new Map();
    const issueCollections = [];

    const candidates = new Map();

    const root = jiraContext.issue;

    candidates.set(root.key, {
      key: root.key,
      id: root.id,
      depth: 0
    });

    // The parent and subtasks are part of the same change: subtasks often
    // carry the actual pull requests. They come straight from the root
    // issue, so they are queried even if dependency traversal failed.
    const hierarchy = [
      jiraContext.relationships?.parent,
      ...(jiraContext.relationships?.subtasks || [])
    ].filter(Boolean);

    for (const issue of [...hierarchy, ...(traversal?.issues || [])]) {
      if (!issue.key || candidates.has(issue.key)) {
        continue;
      }

      candidates.set(issue.key, {
        key: issue.key,
        id: issue.id,
        depth: issue.depth ?? 1
      });
    }

    const allIssues = Array.from(
      candidates.values()
    ).sort((a, b) => a.depth - b.depth);

    const selectedIssues = allIssues.slice(
      0,
      maxIssues
    );

    const truncated =
      allIssues.length > selectedIssues.length;

    function consume(issue, result) {
      issueCollections.push({
        issueKey: issue.key,
        depth: issue.depth,
        status: result.status,
        complete: result.complete,
        pullRequestCount:
          result.items?.length ?? null,
        error: result.error ?? null
      });

      if (result.status !== 'collected') {
        warnings.push({
          source: 'developmentContext',
          code: 'COLLECTION_FAILED',
          message:
            `${issue.key}: ${
              result.error || 'Collection unavailable'
            }`
        });

        return;
      }

      if (!result.complete) {
        warnings.push({
          source: 'developmentContext',
          code: 'PARTIAL_COLLECTION',
          message:
            `Additional pull requests exist for ${issue.key}.`
        });
      }

      for (const item of result.items || []) {
        const existing = pullRequests.get(item.id);

        const linkedIssues = new Set([
          ...(existing?.linkedIssues || []),
          issue.key
        ]);

        pullRequests.set(item.id, {
          ...existing,
          ...item,
          linkedIssues: Array.from(linkedIssues)
        });
      }
    }

    // Query linked pull requests through a bounded worker pool, then
    // consume the results in issue order so the output is deterministic.
    const results = await mapWithConcurrency(
      selectedIssues,
      concurrency,
      async issue => {
        if (
          issue.key === root.key &&
          issueGraph?.relationships?.pullRequests
        ) {
          return {
            issue,
            result:
              issueGraph.relationships.pullRequests
          };
        }

        if (!cloudId || !issue.id) {
          return {
            issue,
            result: {
              status: 'unavailable',
              items: null,
              complete: false,
              error: 'Missing issue identifier'
            }
          };
        }

        const ari =
          `ari:cloud:jira:${cloudId}:issue/${issue.id}`;

        const result =
          await this.issueGraphAdapter
            .collectPullRequests(ari);

        return { issue, result };
      }
    );

    for (const { issue, result } of results) {
      consume(issue, result);
    }

    for (const pr of pullRequests.values()) {
      if (!pr.repositoryId) continue;

      const existing =
        repositories.get(pr.repositoryId);

      repositories.set(pr.repositoryId, {
        id: pr.repositoryId,
        type: 'REPOSITORY',
        provider:
          pr.provider || existing?.provider || null,

        metadataStatus: 'identifier-only',

        pullRequestIds: Array.from(
          new Set([
            ...(existing?.pullRequestIds || []),
            pr.id
          ])
        )
      });
    }

    const items = Array.from(
      pullRequests.values()
    );

    const collectedCount =
      issueCollections.filter(
        item => item.status === 'collected'
      ).length;

    const incomplete = issueCollections.some(
      item => !item.complete
    );

    if (truncated) {
      warnings.push({
        source: 'developmentContext',
        code: 'COLLECTION_LIMIT_REACHED',
        message:
          'Additional connected issues were not queried.'
      });
    }

    if (!traversal || traversal.status !== 'collected') {
      warnings.push({
        source: 'developmentContext',
        code: 'DEPENDENCY_COVERAGE_INCOMPLETE',
        message:
          'Development discovery depends on incomplete dependency traversal.'
      });
    }

    return {
      source: 'teamworkGraph',
      retrievedAt,

      status:
        collectedCount === 0
          ? 'failed'
          : incomplete ||
              truncated ||
              traversal?.status !== 'collected'
            ? 'partial'
            : 'collected',

      pullRequests: items,

      repositories: Array.from(
        repositories.values()
      ),

      issueCollections,

      statistics: {
        issuesDiscovered: allIssues.length,
        issuesQueried: issueCollections.length,

        pullRequests: items.length,

        openPullRequests: items.filter(
          pr => pr.status === 'OPEN'
        ).length,

        mergedPullRequests: items.filter(
          pr => pr.status === 'MERGED'
        ).length,

        declinedPullRequests: items.filter(
          pr => pr.status === 'DECLINED'
        ).length,

        repositories: repositories.size,
        truncated
      },

      warnings
    };
  }
}