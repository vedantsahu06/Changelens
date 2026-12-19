import { route } from '@forge/api';

import {
  extractText
} from '../../../shared/utils/adf.js';
import { jiraRequest } from '../../../shared/utils/forge-request.js';


const FIELDS = [
  'summary',
  'description',
  'issuetype',
  'status',
  'priority',
  'resolution',
  'resolutiondate',
  'created',
  'updated',
  'labels',
  'components',
  'project',
  'issuelinks'
];


export class HistoricalSearchAdapter {

  async search(jql, maxPages = 2) {

    const issues = [];

    let nextPageToken = null;
    let complete = false;
    let pages = 0;

    const seenTokens = new Set();


    for (let page = 0; page < maxPages; page++) {

      const body = {
        jql,

        fields: FIELDS,

        maxResults: 50
      };


      if (nextPageToken) {
        body.nextPageToken = nextPageToken;
      }


      const response = await jiraRequest({
        path: route`/rest/api/3/search/jql`,
        idempotent: true,
        options: {
          method: 'POST',

          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },

          body: JSON.stringify(body)
        }
      });


      if (!response.ok) {

        const errorBody = await response.text();

        throw new Error(
          `Historical search failed: HTTP ${
            response.status
          }: ${errorBody.slice(0, 300)}`
        );
      }


      const data = await response.json();

      pages++;

      issues.push(
        ...(data.issues || [])
      );


      if (
        data.isLast === true ||
        !data.nextPageToken
      ) {
        complete = true;
        break;
      }


      if (seenTokens.has(data.nextPageToken)) {
        break;
      }

      seenTokens.add(data.nextPageToken);

      nextPageToken = data.nextPageToken;
    }


    return {
      issues: issues.map(issue =>
        this.normalize(issue)
      ),

      complete,

      pages,

      retrieved: issues.length
    };
  }


  normalize(issue) {

    const fields = issue.fields || {};

    return {
      id: issue.id,

      key: issue.key,

      summary: fields.summary || '',

      description:
        extractText(fields.description) || '',

      issueType:
        fields.issuetype?.name || null,

      status:
        fields.status?.name || null,

      statusCategory:
        fields.status?.statusCategory?.key || null,

      priority:
        fields.priority?.name || null,

      resolution:
        fields.resolution?.name || null,

      resolvedAt:
        fields.resolutiondate || null,

      createdAt:
        fields.created || null,

      updatedAt:
        fields.updated || null,

      projectKey:
        fields.project?.key || null,

      labels:
        fields.labels || [],

      components: (
        fields.components || []
      ).map(component => ({
        id: component.id,
        name: component.name
      })),

      linkedIssueKeys: [
        ...new Set(
          (fields.issuelinks || [])
            .map(link =>
              link.inwardIssue?.key ||
              link.outwardIssue?.key
            )
            .filter(Boolean)
        )
      ],

      source: 'jira'
    };
  }
}