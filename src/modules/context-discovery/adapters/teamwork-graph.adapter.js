
import { teamworkGraphRequest } from '../../../shared/utils/forge-request.js';

export class TeamworkGraphAdapter {
  async execute(query, variables = {}) {
    const response = await teamworkGraphRequest({ query, variables });

    if (!response.ok) {
      throw new Error(
        `Teamwork Graph request failed: ${response.status}`
      );
    }

    const result = await response.json();

    if (result.errors?.length) {
      throw new Error(
        result.errors.map(error => error.message).join('; ')
      );
    }

    if (!result.data) {
      throw new Error('Teamwork Graph returned no data.');
    }

    return result.data;
  }

  async collect(jiraContext) {
    const retrievedAt = new Date().toISOString();

    const assignee = jiraContext.people.assignee;

    if (!assignee?.accountId) {
      return {
        source: 'teamworkGraph',
        status: 'unavailable',
        retrievedAt,
        reason: 'No issue assignee available.'
      };
    }

    const userId =
      `ari:cloud:identity::user/${assignee.accountId}`;

    const query = `
      query ChangeLens_AssignedWork($userId: ID!) {
        atlassianUserAssignedJiraWorkItems(
          userId: $userId
          first: 25
        ) {
          edges {
            node {
              ... on JiraWorkItem {
                id
                key
                title: summary
              }
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }

        atlassianUserInTeams(
          userId: $userId
          first: 25
        ) {
          edges {
            node {
              ... on AtlassianTeam {
                id
                displayName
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

    const data = await this.execute(query, { userId });

    const work = data.atlassianUserAssignedJiraWorkItems;
    const teams = data.atlassianUserInTeams;

    if (!work || !teams) {
      throw new Error('Graph connections are unavailable.');
    }

    const assignedWork = work.edges
    .map(edge => edge.node)
    .filter(Boolean)
    .map(item => ({
        id: item.id,
        key: item.key ?? null,
        title: item.title ?? null,
        status: null
    }));

    const teamMemberships = teams.edges
      .map(edge => edge.node)
      .filter(Boolean)
      .map(team => ({
        id: team.id,
        name: team.displayName
      }));

    return {
      source: 'teamworkGraph',
      status: 'collected',
      retrievedAt,

      ownership: {
        accountId: assignee.accountId,
        displayName: assignee.displayName,
        teams: teamMemberships
      },

      assignedWork,

      coverage: {
        assignedWorkComplete: !work.pageInfo.hasNextPage,
        teamsComplete: !teams.pageInfo.hasNextPage,
        permissionFiltered: true
      }
    };
  }
}
