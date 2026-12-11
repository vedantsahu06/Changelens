/**
 * A small, realistic Jira / Confluence / JSM / Teamwork Graph site used by
 * the M0 tests. `createSite()` returns the route table for `installForge`
 * plus the raw data so individual tests can tweak it before installing.
 */

import { jsonResponse } from './forge-test-kit.mjs';

export const CLOUD_ID = 'cloud-123';

export const SERVICE_ID =
  'ari:cloud:graph::service/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';

function adf(text) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
  };
}

function ref(key, id, summary, extra = {}) {
  return {
    id,
    key,
    fields: {
      summary,
      status: { name: extra.status || 'Open' },
      issuetype: { name: extra.issueType || 'Task' },
      priority: { name: 'Medium' }
    }
  };
}

function link(id, type, direction, target) {
  return direction === 'outward'
    ? { id, type, outwardIssue: target }
    : { id, type, inwardIssue: target };
}

const BLOCKS = { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' };
const CAUSES = { name: 'Problem/Incident', outward: 'causes', inward: 'is caused by' };

export function createSite() {
  const issues = {
    'CL-1': {
      id: '10001',
      key: 'CL-1',
      fields: {
        summary: 'Payment gateway timeout during checkout retries',
        description: adf('Checkout retries hit the payment gateway timeout.'),
        issuetype: { name: 'Bug' },
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        priority: { name: 'High' },
        assignee: { accountId: 'acc-1', displayName: 'Dev One', active: true },
        reporter: { accountId: 'acc-2', displayName: 'Rep Two', active: true },
        project: { id: '100', key: 'CL', name: 'ChangeLens' },
        labels: ['payments', 'timeout'],
        components: [{ id: 'c1', name: 'Checkout' }],
        fixVersions: [],
        versions: [],
        issuelinks: [
          link('500', BLOCKS, 'outward', ref('CL-2', '10002', 'Gateway client upgrade')),
          link('501', CAUSES, 'inward', ref('CLOPS-7', '20007', 'Checkout outage', { issueType: '[System] Incident' }))
        ],
        subtasks: [ref('CL-3', '10003', 'Add retry jitter', { issueType: 'Sub-task' })],
        parent: ref('CL-0', '10000', 'Checkout reliability epic', { issueType: 'Epic' }),
        created: '2026-11-01T10:00:00.000+0000',
        updated: '2026-11-02T10:00:00.000+0000',
        resolution: null,
        resolutiondate: null
      }
    },

    'CL-2': {
      id: '10002',
      key: 'CL-2',
      fields: {
        summary: 'Gateway client upgrade',
        description: adf('Upgrade the gateway client library.'),
        issuetype: { name: 'Task' },
        status: { name: 'Open', statusCategory: { key: 'new' } },
        priority: { name: 'Medium' },
        assignee: { accountId: 'acc-3', displayName: 'Dev Three' },
        project: { id: '100', key: 'CL', name: 'ChangeLens' },
        labels: [],
        components: [],
        issuelinks: [
          link('500', BLOCKS, 'inward', ref('CL-1', '10001', 'Payment gateway timeout')),
          link('502', BLOCKS, 'outward', ref('CL-4', '10004', 'Deprecate v1 gateway'))
        ],
        resolution: null,
        created: '2026-10-01T10:00:00.000+0000',
        updated: '2026-10-02T10:00:00.000+0000',
        resolutiondate: null
      }
    },

    'CLOPS-7': {
      id: '20007',
      key: 'CLOPS-7',
      fields: {
        summary: 'Checkout outage',
        description: adf('Checkout failed for 20 minutes.'),
        issuetype: { name: '[System] Incident' },
        status: { name: 'Resolved', statusCategory: { key: 'done' } },
        priority: { name: 'Highest' },
        assignee: null,
        project: { id: '200', key: 'CLOPS', name: 'Ops' },
        labels: ['payments'],
        components: [],
        issuelinks: [
          link('501', CAUSES, 'outward', ref('CL-1', '10001', 'Payment gateway timeout'))
        ],
        resolution: { name: 'Done' },
        created: '2026-09-01T10:00:00.000+0000',
        updated: '2026-09-01T12:00:00.000+0000',
        resolutiondate: '2026-09-01T11:00:00.000+0000',
        customfield_affected: [{ id: SERVICE_ID }],
        customfield_severity: { value: 'Sev 1' }
      }
    },

    'CL-4': {
      id: '10004',
      key: 'CL-4',
      fields: {
        summary: 'Deprecate v1 gateway',
        description: null,
        issuetype: { name: 'Task' },
        status: { name: 'Done', statusCategory: { key: 'done' } },
        priority: { name: 'Low' },
        assignee: null,
        project: { id: '100', key: 'CL', name: 'ChangeLens' },
        labels: [],
        components: [],
        issuelinks: [
          link('502', BLOCKS, 'inward', ref('CL-2', '10002', 'Gateway client upgrade'))
        ],
        resolution: { name: 'Done' },
        created: '2026-08-01T10:00:00.000+0000',
        updated: '2026-08-02T10:00:00.000+0000',
        resolutiondate: '2026-08-02T10:00:00.000+0000'
      }
    }
  };

  const historical = [
    {
      id: '9001',
      key: 'CL-90',
      fields: {
        summary: 'Payment gateway timeout on refunds',
        description: adf('Gateway timeout fixed by raising the client timeout.'),
        issuetype: { name: 'Bug' },
        status: { name: 'Done', statusCategory: { key: 'done' } },
        priority: { name: 'High' },
        resolution: { name: 'Fixed' },
        resolutiondate: '2026-01-02T10:00:00.000+0000',
        created: '2026-01-01T10:00:00.000+0000',
        updated: '2026-01-02T10:00:00.000+0000',
        labels: ['payments'],
        components: [],
        project: { key: 'CL' },
        issuelinks: []
      }
    }
  ];

  const pullRequestsByIssueId = {
    '10001': [{ id: 'ari:pr/1', title: 'Raise gateway timeout', status: 'OPEN', repositoryId: 'ari:repo/9' }],
    '10003': [{ id: 'ari:pr/3', title: 'Retry jitter', status: 'MERGED', repositoryId: 'ari:repo/9' }],
    '10002': [{ id: 'ari:pr/2', title: 'Bump gateway client', status: 'MERGED', repositoryId: 'ari:repo/9' }]
  };

  const remoteLinks = {
    'CL-1': [
      {
        id: 1,
        application: { type: 'com.atlassian.confluence', name: 'Confluence' },
        relationship: 'mentioned in',
        object: {
          url: 'https://site.atlassian.net/wiki/pages/viewpage.action?pageId=777',
          title: 'Checkout runbook'
        }
      }
    ]
  };

  const pages = {
    '700': { id: '700', title: 'CL-1 investigation notes', text: 'Notes for CL-1 and the payments gateway.' },
    '701': { id: '701', title: 'Rapid response guide', text: 'A rapid guide unrelated to the issue.' },
    '777': { id: '777', title: 'Checkout runbook', text: 'Runbook for the checkout service.' }
  };

  const confluenceSearchResults = [
    { content: { id: '700' }, url: '/pages/700' },
    { content: { id: '701' }, url: '/pages/701' }
  ];

  const fields = [
    { id: 'customfield_affected', name: 'Affected services' },
    { id: 'customfield_severity', name: 'Severity' }
  ];

  function issueByPath(path) {
    const match = path.match(/^\/rest\/api\/3\/issue\/([^/?]+)\?/);
    return match ? issues[decodeURIComponent(match[1])] : null;
  }

  function graph({ options }) {
    const { query, variables } = options;

    if (query.includes('atlassianUserAssignedJiraWorkItems')) {
      return jsonResponse({
        data: {
          atlassianUserAssignedJiraWorkItems: {
            edges: [{ node: { id: 'ari:issue/10001', key: 'CL-1', title: 'Payment gateway timeout' } }],
            pageInfo: { hasNextPage: false }
          },
          atlassianUserInTeams: {
            edges: [{ node: { id: 'ari:team/1', displayName: 'Payments' } }],
            pageInfo: { hasNextPage: false }
          }
        }
      });
    }

    const field = query.match(/\b(jiraWorkItem\w+)\(/)?.[1];
    const issueId = variables.issueId.split('/').pop();
    const items =
      field === 'jiraWorkItemLinkedExternalPullRequests'
        ? (pullRequestsByIssueId[issueId] || []).map(pr => ({ __typename: 'ExternalPullRequest', ...pr }))
        : [];

    return jsonResponse({
      data: { [field]: { edges: items.map(node => ({ node })), pageInfo: { hasNextPage: false } } }
    });
  }

  function search({ options }) {
    const body = JSON.parse(options.body);

    if (body.jql.includes('[System] Incident')) {
      site.incidentQueries.push(body.jql);
      return jsonResponse({ issues: site.incidentSearchResults(body.jql), isLast: true });
    }

    site.historicalQueries.push(body.jql);
    return jsonResponse({ issues: historical, isLast: true });
  }

  const site = {
    issues,
    historical,
    pages,
    remoteLinks,
    fields,
    pullRequestsByIssueId,
    confluenceSearchResults,
    incidentQueries: [],
    historicalQueries: [],
    confluenceQueries: [],

    // Simulates Jira's JQL evaluation over the incident pool: the linked
    // incident CLOPS-7 is older than 60 unrelated, recently updated ones.
    incidentPool: [
      issues['CLOPS-7'],
      ...Array.from({ length: 60 }, (_, index) => ({
        id: String(30000 + index),
        key: `CLOPS-${100 + index}`,
        fields: {
          summary: `Unrelated incident ${index}`,
          issuetype: { name: '[System] Incident' },
          status: { name: 'Resolved', statusCategory: { key: 'done' } },
          project: { key: 'CLOPS' },
          labels: [],
          issuelinks: [],
          updated: `2026-12-${String(1 + (index % 9)).padStart(2, '0')}T10:00:00.000+0000`
        }
      }))
    ],

    incidentSearchResults(jql) {
      const linkedTo = [...jql.matchAll(/linkedIssues\("([^"]+)"\)/g)].map(m => m[1]);
      const keyList = [...(jql.match(/key in \(([^)]*)\)/)?.[1] || '').matchAll(/"([^"]+)"/g)].map(m => m[1]);
      const labelList = [...(jql.match(/labels in \(([^)]*)\)/)?.[1] || '').matchAll(/"([^"]+)"/g)].map(m => m[1]);
      const targeted = linkedTo.length || keyList.length || labelList.length;

      const sorted = [...site.incidentPool].sort((a, b) =>
        String(b.fields.updated).localeCompare(String(a.fields.updated))
      );

      if (!targeted) return sorted.slice(0, 50);

      return sorted.filter(issue =>
        keyList.includes(issue.key) ||
        (issue.fields.labels || []).some(label => labelList.includes(label)) ||
        (issue.fields.issuelinks || []).some(link =>
          linkedTo.includes((link.outwardIssue || link.inwardIssue)?.key)
        )
      ).slice(0, 50);
    },

    routes() {
      return [
        [/^\/rest\/api\/3\/issue\/[^/]+\/comment/, () => jsonResponse({ comments: [], total: 0 })],
        [/^\/rest\/api\/3\/issue\/[^/]+\/remotelink/, ({ path }) => {
          const key = decodeURIComponent(path.split('/')[5]);
          return jsonResponse(site.remoteLinks[key] || []);
        }],
        [/^\/rest\/api\/3\/issue\/[^/]+\?/, ({ path }) => {
          const issue = issueByPath(path);
          return issue ? jsonResponse(issue) : jsonResponse({}, 404);
        }],
        ['/rest/api/3/field', () => jsonResponse(site.fields)],
        ['/rest/api/3/search/jql', search],
        ['graphql', graph],
        ['/wiki/rest/api/search', ({ path }) => {
          site.confluenceQueries.push(decodeURIComponent(path));
          return jsonResponse({ results: site.confluenceSearchResults, _links: {} });
        }],
        [/^\/wiki\/api\/v2\/pages\//, ({ path }) => {
          const id = path.split('/')[5].split('?')[0];
          const page = site.pages[id];
          if (!page) return jsonResponse({}, 404);
          return jsonResponse({
            id: page.id,
            title: page.title,
            spaceId: 's1',
            status: 'current',
            version: { number: 1, createdAt: '2026-01-01T00:00:00Z' },
            _links: { webui: `/pages/${page.id}` },
            body: { atlas_doc_format: { value: JSON.stringify(adf(page.text)) } }
          });
        }],
        ['/jsm/api/v1/services/', () => jsonResponse({ name: 'Checkout API', tier: 1 })],
        ['/rest/servicedeskapi/assets/workspace', () => jsonResponse({ values: [] })],
        [/^\/rest\/servicedeskapi\/request\/[^/]+\/status/, () => jsonResponse({ values: [], isLastPage: true })],
        [/^\/rest\/servicedeskapi\/request\/[^/]+\/sla/, () => jsonResponse({ values: [], isLastPage: true })],
        [/^\/rest\/servicedeskapi\/request\//, () => jsonResponse({ requestTypeId: '1', serviceDeskId: '2' })]
      ];
    }
  };

  return site;
}
