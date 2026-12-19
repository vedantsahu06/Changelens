
export function createContextSnapshot({
  issueKey,
  jiraContext
}) {
  const warnings = [];

  if (jiraContext.comments.status === 'failed') {
    warnings.push({
      source: 'jira.comments',
      code: 'COLLECTION_FAILED',
      message: jiraContext.comments.error
    });
  } else if (!jiraContext.comments.complete) {
    warnings.push({
      source: 'jira.comments',
      code: 'PARTIAL_COLLECTION',
      message: 'Only a subset of comments was collected.'
    });
  }

  for (const field of jiraContext.unavailableFields) {
    warnings.push({
      source: 'jira',
      code: 'FIELD_UNAVAILABLE',
      field
    });
  }

  return {
    schemaVersion: '1.0.0',

    issueKey,

    generatedAt: new Date().toISOString(),

    status: 'partial',

    sources: {
      jira: {
        status: warnings.length
          ? 'partial'
          : 'collected',
        retrievedAt: jiraContext.retrievedAt
      },

      teamworkGraph: {
        status: 'not_integrated'
      },

      confluence: {
        status: 'not_integrated'
      },

      jiraServiceManagement: {
        status: 'not_integrated'
      },

      historicalKnowledge: {
        status: 'not_integrated'
      },

      bitbucket: {
        status: 'not_integrated',
        retrievedAt: null,
        provider: 'bitbucket'
      }
    },

    context: {
      jira: jiraContext,
      teamworkGraph: null,
      confluence: null,
      jiraServiceManagement: null,
      historicalKnowledge: null,
      codeContext: null
    },

    warnings
  };
}

/**
 * Overall snapshot status, derived from its sources once discovery ends.
 *
 * - 'collected': every integrated source was fully collected and the graph
 *   passed validation.
 * - 'partial': anything less. Sources still marked 'not_integrated' (a
 *   placeholder that was never collected) are not counted against the
 *   snapshot. Code context (pull requests from Bitbucket, GitHub or GitLab)
 *   is collected as 'developmentContext' through Jira's development panel,
 *   so there is no separate Bitbucket source.
 *
 * The snapshot starts as 'partial' and keeps that value until discovery
 * finishes, so a snapshot that is still being built never claims to be
 * complete.
 */
export function summarizeSnapshotStatus(snapshot) {
  const statuses = Object.values(snapshot.sources || {})
    .map(source => source?.status)
    .filter(status => status !== 'not_integrated');

  const complete =
    statuses.length > 0 &&
    statuses.every(status => status === 'collected') &&
    snapshot.validation?.status !== 'invalid';

  return complete ? 'collected' : 'partial';
}
