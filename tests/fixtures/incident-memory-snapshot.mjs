/**
 * Test fixture: a context snapshot shaped like the output of M0.
 *
 * All identifiers and text are fictional test data. They mirror the
 * structures produced by the M0 adapters so that M2 can be tested
 * without the Forge runtime.
 */

const SERVICE_PAYMENTS = 'ari:cloud:graph::service/payments-0001';

const SERVICE_LEDGER = 'ari:cloud:graph::service/ledger-0002';


function node(id, type) {
  return { id, type, label: id, data: {}, sources: ['test'] };
}


function edge(source, target, type) {
  const id = JSON.stringify([source, target, type, type]);
  return { id, source, target, type, label: type, evidence: [] };
}


export function createSnapshot(overrides = {}) {

  const snapshot = {

    schemaVersion: '1.0.0',

    issueKey: 'PAY-10',

    sources: {
      jira: { status: 'collected' },
      jiraServiceManagement: { status: 'collected' },
      historicalKnowledge: { status: 'collected' },
      confluence: { status: 'collected' },
      dependencyTraversal: { status: 'collected' },
      developmentContext: { status: 'collected' }
    },

    context: {

      jira: {
        issue: {
          id: '10010',
          key: 'PAY-10',
          summary: 'Add automatic retries for payment requests that hit gateway timeouts',
          description:
            'Retry failed payment requests after network timeouts without creating duplicate charges.',
          issueType: 'Story',
          status: 'In Progress',
          statusCategory: 'indeterminate'
        },
        project: { id: '1', key: 'PAY', name: 'Payments' },
        labels: ['payments', 'retry'],
        components: [{ id: 'c1', name: 'Checkout' }],
        relationships: {
          parent: null,
          subtasks: [],
          linkedIssues: [
            {
              id: 'l1',
              relationship: 'relates to',
              target: { id: '10011', key: 'PAY-11', summary: 'Duplicate charge after timeout' }
            }
          ]
        }
      },

      dependencyTraversal: {
        status: 'collected',
        issues: [
          {
            key: 'PAY-10',
            depth: 0
          },
          {
            key: 'PAY-11',
            id: '10011',
            depth: 1,
            summary: 'Duplicate charge after payment timeout',
            description:
              'Customers were charged twice when the gateway timed out. Root cause: retries were not idempotent.',
            issueType: 'Bug',
            status: 'Done',
            statusCategory: 'done',
            resolution: 'Fixed',
            labels: ['payments'],
            components: [{ id: 'c1', name: 'Checkout' }],
            linkedIssues: []
          },
          {
            key: 'PAY-12',
            id: '10012',
            depth: 1,
            summary: 'Write regression tests for checkout',
            description: 'Add coverage.',
            issueType: 'Task',
            status: 'To Do',
            statusCategory: 'new',
            labels: [],
            components: [],
            linkedIssues: []
          },
          {
            key: 'PAY-13',
            id: '10013',
            depth: 1,
            summary: 'Add payment retry regression tests',
            description: 'Cover retry limits and backoff.',
            issueType: 'Task',
            status: 'In Progress',
            statusCategory: 'indeterminate',
            labels: ['payments'],
            components: [],
            linkedIssues: []
          }
        ],
        relationships: []
      },

      jiraServiceManagement: {
        status: 'collected',
        incidents: [
          {
            id: '20001',
            key: 'OPS-1',
            summary: 'Duplicate customer charges following payment timeout',
            description:
              'Retry storm after gateway timeout produced duplicate transactions.',
            status: 'Resolved',
            statusCategory: 'done',
            resolution: 'Done',
            createdAt: '2026-01-10T10:00:00.000Z',
            resolvedAt: '2026-01-20T10:00:00.000Z',
            priority: 'High',
            severity: { value: 'Sev-1' },
            labels: ['payments'],
            projectKey: 'OPS',
            affectedServiceIds: [SERVICE_PAYMENTS],
            linkedIssues: ['PAY-11'],
            discovery: { relationship: 'EXPLICIT_INCIDENT_LINK' }
          },
          {
            id: '20002',
            key: 'OPS-2',
            summary: 'Aggressive retry policy overloads payment gateway',
            description:
              'Retries without backoff caused gateway overload and timeouts.',
            status: 'Investigating',
            statusCategory: 'indeterminate',
            resolution: null,
            createdAt: '2026-05-02T10:00:00.000Z',
            priority: 'Highest',
            labels: ['payments', 'retry'],
            projectKey: 'OPS',
            affectedServiceIds: [SERVICE_PAYMENTS],
            linkedIssues: [],
            discovery: { relationship: 'POTENTIALLY_RELATED_INCIDENT' }
          },
          {
            id: '20003',
            key: 'OPS-3',
            summary: 'Ledger report export slow',
            description: 'Export page loads slowly for finance.',
            status: 'Closed',
            statusCategory: 'done',
            resolution: 'Done',
            labels: ['reporting'],
            projectKey: 'OPS',
            affectedServiceIds: [SERVICE_LEDGER],
            linkedIssues: [],
            discovery: { relationship: 'POTENTIALLY_RELATED_INCIDENT' }
          }
        ],
        services: [
          { id: SERVICE_PAYMENTS, name: 'Payments', affectedIncidentKeys: ['OPS-1', 'OPS-2'] },
          { id: SERVICE_LEDGER, name: 'Ledger', affectedIncidentKeys: ['OPS-3'] }
        ]
      },

      historicalKnowledge: {
        status: 'collected',
        candidates: [
          {
            id: '10020',
            key: 'PAY-20',
            summary: 'Payment retry created duplicate transactions under concurrent requests',
            description:
              'Concurrent retries raced on the transaction lock. Root cause: missing idempotency key. Lesson: always use idempotency keys for retries.',
            issueType: 'Bug',
            status: 'Done',
            statusCategory: 'done',
            resolution: 'Done',
            labels: ['payments', 'retry'],
            components: [{ id: 'c1', name: 'Checkout' }],
            linkedIssueKeys: [],
            retrievalEvidence: {
              matchedKeywords: ['payment', 'retry'],
              matchedLabels: ['payments'],
              explicitlyLinked: false
            }
          },
          {
            id: '10021',
            key: 'PAY-21',
            summary: 'Update payment page colours',
            description: 'Cosmetic change to the payments page.',
            issueType: 'Task',
            status: 'Done',
            statusCategory: 'done',
            resolution: "Won't Do",
            labels: ['ui'],
            components: [],
            linkedIssueKeys: [],
            retrievalEvidence: { matchedKeywords: ['payment'], matchedLabels: [] }
          }
        ]
      },

      confluence: {
        status: 'collected',
        documents: [
          {
            id: '900',
            title: 'Postmortem: duplicate charges (OPS-1)',
            content:
              'Summary of OPS-1. Root cause: retries were not idempotent. Lessons learned: add idempotency keys to every retry. Action item: add a regression test for retries under timeouts.',
            explicitIssueMention: false,
            webUrl: '/wiki/spaces/OPS/pages/900'
          },
          {
            id: '901',
            title: 'Checkout architecture overview',
            content: 'Describes the checkout flow.',
            explicitIssueMention: false
          }
        ]
      },

      developmentContext: {
        status: 'collected',
        pullRequests: [
          {
            id: 'ari:pr/1',
            title: 'Add idempotency keys',
            status: 'MERGED',
            linkedIssues: ['PAY-11']
          }
        ]
      }
    },

    graph: {
      rootId: 'issue:PAY-10',
      nodes: [
        node('issue:PAY-10', 'ISSUE'),
        node('issue:PAY-11', 'ISSUE'),
        node('issue:PAY-12', 'ISSUE'),
        node('issue:PAY-13', 'ISSUE'),
        node('issue:OPS-1', 'INCIDENT'),
        node('issue:OPS-2', 'INCIDENT'),
        node('issue:OPS-3', 'INCIDENT'),
        node('issue:PAY-20', 'HISTORICAL_ISSUE'),
        node('issue:PAY-21', 'HISTORICAL_ISSUE'),
        node(`service:${SERVICE_PAYMENTS}`, 'SERVICE'),
        node(`service:${SERVICE_LEDGER}`, 'SERVICE'),
        node('document:confluence:900', 'DOCUMENT'),
        node('document:confluence:901', 'DOCUMENT'),
        node('external:ari:pr/1', 'PULL_REQUEST')
      ],
      edges: [
        edge('issue:PAY-10', 'issue:PAY-11', 'ISSUE_LINK'),
        edge('issue:PAY-11', 'issue:OPS-1', 'LINKED_INCIDENT'),
        edge('issue:PAY-10', 'issue:OPS-2', 'POTENTIALLY_RELATED_INCIDENT'),
        edge('issue:OPS-1', `service:${SERVICE_PAYMENTS}`, 'AFFECTS_SERVICE'),
        edge('issue:OPS-2', `service:${SERVICE_PAYMENTS}`, 'AFFECTS_SERVICE'),
        edge('issue:OPS-3', `service:${SERVICE_LEDGER}`, 'AFFECTS_SERVICE'),
        edge('issue:PAY-10', 'issue:PAY-20', 'POTENTIALLY_RELATED_HISTORICAL_ISSUE'),
        edge('issue:PAY-11', 'external:ari:pr/1', 'LINKED_PULL_REQUEST'),
        edge('issue:PAY-10', 'document:confluence:900', 'POTENTIALLY_RELATED_DOCUMENT')
      ]
    },

    validation: { status: 'valid', graphIntegrity: 'passed' },

    warnings: []
  };

  return { ...snapshot, ...overrides };

}

export const TEST_SNAPSHOT_ID = '6f1c1c3e-5f43-4a43-9a3c-2a8f2b1b9d10';
