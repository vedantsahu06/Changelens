
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';

const resolver = new Resolver();

resolver.define('fetchIssue', async (req) => {
  try {
    const issueKey = req.context?.extension?.issue?.key;

    if (!issueKey) {
      throw new Error('Jira issue context is unavailable.');
    }

    console.log(`Fetching Jira issue: ${issueKey}`);

    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,issuetype,status,priority,assignee,labels`,
      {
        headers: {
          Accept: 'application/json'
        }
      }
    );

    if (!response.ok) {
      console.error(
        `Jira API request failed: ${response.status}`
      );

      throw new Error(
        `Jira API request failed with status ${response.status}`
      );
    }

    const data = await response.json();
    const fields = data.fields;

    return {
      key: data.key,
      summary: fields.summary,
      issueType: fields.issuetype?.name || 'Unknown',
      status: fields.status?.name || 'Unknown',
      priority: fields.priority?.name || 'Not assigned',
      assignee: fields.assignee?.displayName || 'Unassigned',
      labels: fields.labels || []
    };

  } catch (error) {
    console.error('Context retrieval failed:', error);
    throw error;
  }
});

export const handler = resolver.getDefinitions();
