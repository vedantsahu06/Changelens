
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

      bitbucket: {
        status: 'not_integrated'
      },

      jiraServiceManagement: {
        status: 'not_integrated'
      },

      historicalKnowledge: {
        status: 'not_integrated'
      }
    },

    context: {
      jira: jiraContext,
      teamworkGraph: null,
      confluence: null,
      bitbucket: null,
      jiraServiceManagement: null,
      historicalKnowledge: null
    },

    warnings
  };
}
