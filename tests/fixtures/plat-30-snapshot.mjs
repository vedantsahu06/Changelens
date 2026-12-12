/**
 * Snapshot shaped like the PLAT-30 demo issue ("Datadog service connector
 * upgrade"): a change with a single linked bug, PLAT-33511 "Bug in prod".
 */

import {
  createSnapshot
} from './incident-memory-snapshot.mjs';


const DAY_MS = 24 * 60 * 60 * 1000;

const iso = offsetDays => new Date(Date.now() + offsetDays * DAY_MS).toISOString();


/**
 * Builds a snapshot shaped like the PLAT-30 demo issue: a change with a
 * single linked bug. `relationship` is the link name as seen from the
 * change, and `bugCreatedOffset` is the bug's creation time in days
 * relative to now (the change was created 10 days ago).
 */
export function platSnapshot({
  relationship = 'blocks',
  bugCreatedOffset = 0,
  bugStatus = 'To Do',
  bugStatusCategory = 'new',
  bugPriority = 'Critical',
  bugDescription = '',
  bugSummary = 'Bug in prod',
  storySummary = 'Datadog service connector upgrade',
  storyDescription = 'Upgrade the Datadog connector used by platform services.'
} = {}) {

  const base = createSnapshot();

  return {
    ...base,
    issueKey: 'PLAT-30',
    context: {
      jira: {
        issue: {
          id: '30',
          key: 'PLAT-30',
          summary: storySummary,
          description: storyDescription,
          issueType: 'Story',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          createdAt: iso(-10)
        },
        project: { id: '2', key: 'PLAT', name: 'Platform' },
        labels: [],
        components: [],
        relationships: {
          parent: null,
          subtasks: [],
          linkedIssues: [
            {
              id: 'l-1',
              type: 'Blocks',
              relationship,
              direction: 'outward',
              target: { id: '33511', key: 'PLAT-33511', summary: bugSummary }
            }
          ]
        }
      },
      dependencyTraversal: {
        status: 'collected',
        issues: [
          { key: 'PLAT-30', depth: 0 },
          {
            key: 'PLAT-33511',
            id: '33511',
            depth: 1,
            summary: bugSummary,
            description: bugDescription,
            issueType: 'Bug',
            status: bugStatus,
            statusCategory: bugStatusCategory,
            resolution: bugStatusCategory === 'done' ? 'Fixed' : null,
            priority: bugPriority,
            createdAt: iso(bugCreatedOffset),
            labels: [],
            components: [],
            linkedIssues: []
          }
        ],
        relationships: []
      },
      jiraServiceManagement: { status: 'collected', incidents: [] },
      historicalKnowledge: { status: 'collected', candidates: [] },
      confluence: { status: 'collected', documents: [] },
      developmentContext: { status: 'collected', pullRequests: [] }
    },
    graph: {
      rootId: 'issue:PLAT-30',
      nodes: [
        { id: 'issue:PLAT-30', type: 'ISSUE', label: 'PLAT-30', data: {} },
        { id: 'issue:PLAT-33511', type: 'ISSUE', label: 'PLAT-33511', data: {} }
      ],
      edges: [
        {
          id: 'e1',
          source: 'issue:PLAT-30',
          target: 'issue:PLAT-33511',
          type: 'ISSUE_LINK',
          data: {}
        }
      ]
    }
  };

}


