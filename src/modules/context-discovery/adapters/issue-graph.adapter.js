
import { teamworkGraphRequest } from '../../../shared/utils/forge-request.js';

const RELATIONSHIPS = [
  {
    key: 'goals',
    field: 'jiraWorkItemGoals',
    objectType: 'AtlassianGoal',
    nodeType: 'GOAL',
    relationship: 'LINKED_GOAL'
  },
  {
  key: 'pullRequests',
  field: 'jiraWorkItemLinkedExternalPullRequests',
  objectType: 'ExternalPullRequest',
  nodeType: 'PULL_REQUEST',
  relationship: 'LINKED_PULL_REQUEST',

  fields: `
    title
    description
    displayId
    repositoryId
    status
    createdAt
    lastUpdatedAt
    url

    provider {
      id
      name
    }

    reviewers {
      approvalStatus
    }

    commentCount
    tasksCount
  `
},
  {
    key: 'deployments',
    field: 'jiraWorkItemLinkedExternalDeployments',
    objectType: 'ExternalDeployment',
    nodeType: 'DEPLOYMENT',
    relationship: 'LINKED_DEPLOYMENT'
  },
  {
    key: 'designs',
    field: 'jiraWorkItemLinkedExternalDesigns',
    objectType: 'ExternalDesign',
    nodeType: 'DESIGN',
    relationship: 'LINKED_DESIGN'
  }
];

export class IssueGraphAdapter {
  async collect(issueAri) {
    const results = await Promise.all(
      RELATIONSHIPS.map(async config => {
        try {
          const result = await this.fetchRelationship(
            issueAri,
            config
          );

          return [config.key, result];

        } catch (error) {
          return [
            config.key,
            {
              status: 'failed',
              items: null,
              complete: false,
              error: error.message
            }
          ];
        }
      })
    );

    return {
      source: 'teamworkGraph',
      issueAri,
      retrievedAt: new Date().toISOString(),
      relationships: Object.fromEntries(results)
    };
  }

  async collectPullRequests(issueAri) {
  const config = RELATIONSHIPS.find(
    item => item.key === 'pullRequests'
  );

  try {
    return await this.fetchRelationship(
      issueAri,
      config
    );

  } catch (error) {
    return {
      status: 'failed',
      items: null,
      complete: false,
      error: error.message
    };
  }
}

  async fetchRelationship(issueAri, config) {
    const query = `
      query ChangeLens_${config.key}(
        $issueId: ID!
      ) {
        ${config.field}(
          id: $issueId,
          first: 25
        ) {
          edges {
            node {
              __typename
              ... on ${config.objectType} {
                id
                ${config.fields || ''}
              }
            }
          }

          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;

    const response = await teamworkGraphRequest({
      query,
      variables: { issueId: issueAri }
    });

    if (!response.ok) {
      throw new Error(
        `Graph request failed: ${response.status}`
      );
    }

    const result = await response.json();

    if (result.errors?.length) {
      throw new Error(
        result.errors
          .map(error => error.message)
          .join('; ')
      );
    }

    const connection = result.data?.[config.field];

    if (!connection) {
      throw new Error(
        `${config.field} returned no connection`
      );
    }

    const items = (connection.edges || [])
      .map(edge => edge.node)
      .filter(node => node?.id)
     .map(node => {
  const {
    __typename,
    ...metadata
  } = node;

  return {
    ...metadata,
    id: node.id,
    type: config.nodeType,
    objectType: __typename,
    relationship: config.relationship
  };
});

    return {
      status: 'collected',
      items,
      complete: !connection.pageInfo?.hasNextPage,
      nextCursor:
        connection.pageInfo?.endCursor || null
    };
  }
}
