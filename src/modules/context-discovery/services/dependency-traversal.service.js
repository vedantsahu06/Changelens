
export class DependencyTraversalService {
  constructor({ jiraAdapter }) {
    this.jiraAdapter = jiraAdapter;
  }

  async traverse(rootContext, options = {}) {
    const {
      maxDepth = 2,
      maxIssues = 20,
      concurrency = 4
    } = options;

    const rootKey = rootContext.issue.key;

    const discovered = new Map();
    const relationships = new Map();
    const warnings = [];

    let truncated = false;
    let requestsMade = 0;

    discovered.set(rootKey, {
      ...rootContext.issue,
      depth: 0,
      path: [rootKey],
      collectionStatus: 'collected'
    });

    let frontier = [];

    function registerRelationship(sourceKey, link) {
      const targetKey = link.target?.key;

      if (!targetKey || sourceKey === targetKey) {
        return;
      }

      // Jira returns reciprocal representations of
      // the same issue link. Deduplicate by link ID.

      const id = link.id
        ? `jira-link:${link.id}`
        : JSON.stringify([
            sourceKey,
            targetKey,
            link.relationship
          ]);

      if (relationships.has(id)) return;

      relationships.set(id, {
        id,
        linkId: link.id ?? null,
        sourceKey,
        targetKey,

        type: link.type,
        relationship: link.relationship,
        direction: link.direction,

        evidence: {
          source: 'jira',
          issueKey: sourceKey,
          reference: link.id ?? null
        }
      });
    }

    function discoverNeighbors(source, links, nextFrontier) {
      for (const link of links || []) {
        const target = link.target;

        if (!target?.key) continue;

        registerRelationship(source.key, link);

        // Prevent cycles and repeated API requests.
        if (discovered.has(target.key)) continue;

        if (source.depth >= maxDepth) {
          truncated = true;
          continue;
        }

        if (discovered.size >= maxIssues) {
          truncated = true;
          continue;
        }

        const entry = {
          ...target,
          depth: source.depth + 1,
          path: [...source.path, target.key],
          collectionStatus: 'pending'
        };

        discovered.set(target.key, entry);
        nextFrontier.push(entry);
      }
    }

    // Start with relationships already fetched
    // from the root Jira issue.

    discoverNeighbors(
      discovered.get(rootKey),
      rootContext.relationships.linkedIssues,
      frontier
    );

    // Process each depth level before moving deeper.
    while (frontier.length > 0) {
      const nextFrontier = [];

      for (
        let index = 0;
        index < frontier.length;
        index += concurrency
      ) {
        const batch = frontier.slice(
          index,
          index + concurrency
        );

        const results = await Promise.all(
          batch.map(async entry => {
            try {
              requestsMade += 1;

              const context =
                await this.jiraAdapter.collectDependency(
                  entry.key
                );

              return {
                entry,
                context,
                success: true
              };

            } catch (error) {
              return {
                entry,
                success: false,
                error: error.message
              };
            }
          })
        );

        for (const result of results) {
          const { entry } = result;

          if (!result.success) {
            discovered.set(entry.key, {
              ...entry,
              collectionStatus: 'failed'
            });

            warnings.push({
              source: 'dependencyTraversal',
              issueKey: entry.key,
              code: 'ISSUE_COLLECTION_FAILED',
              message: result.error
            });

            continue;
          }

          const enriched = {
            ...entry,
            ...result.context,

            // Preserve shortest BFS discovery path.
            depth: entry.depth,
            path: entry.path,

            collectionStatus: 'collected'
          };

          discovered.set(entry.key, enriched);

          if (!enriched.linksAvailable) {
            warnings.push({
              source: 'dependencyTraversal',
              issueKey: entry.key,
              code: 'LINKS_UNAVAILABLE',
              message: 'Issue relationships unavailable.'
            });
          }

          discoverNeighbors(
            enriched,
            enriched.linkedIssues,
            nextFrontier
          );
        }
      }

      frontier = nextFrontier;
    }

    const issues = Array.from(discovered.values());

    const links = Array.from(
      relationships.values()
    ).filter(link =>
      discovered.has(link.sourceKey) &&
      discovered.has(link.targetKey)
    );

    const directIssues = issues.filter(
      issue => issue.depth === 1
    );

    const indirectIssues = issues.filter(
      issue => issue.depth > 1
    );

    return {
      rootKey,

      status:
        warnings.length > 0 || truncated
          ? 'partial'
          : 'collected',

      retrievedAt: new Date().toISOString(),

      configuration: {
        maxDepth,
        maxIssues,
        concurrency
      },

      issues,
      relationships: links,
      warnings,

      statistics: {
        discoveredIssues: issues.length - 1,
        directIssues: directIssues.length,
        indirectIssues: indirectIssues.length,
        totalRelationships: links.length,
        requestsMade,

        maximumDepthReached: Math.max(
          ...issues.map(issue => issue.depth)
        ),

        truncated
      }
    };
  }
}
