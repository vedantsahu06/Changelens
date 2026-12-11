// TEST FIXTURE ONLY — not used by application code.
//
// Builds an M0 context snapshot for the blast radius tests. The graph is
// produced by the real M0 graph builder so overlay identifiers are checked
// against what M0 actually emits.
//
// Scenario (links as read from the issue on the left):
//   CL-1 is blocked by CL-2      (direct blocker, in progress)
//   CL-1 is blocked by CL-5      (direct blocker, to do)
//   CL-2 is blocked by CL-7      (transitive blocker, to do)
//   CL-1 relates to CL-3         (resolved historical bug, NOT a blocker)
//   CL-1 relates to CL-4         (documentation task, NOT a blocker)
//   CL-1 blocks CL-6             (direct dependent, in progress)
//   CL-6 blocks CL-8             (transitive dependent, to do)
//   CL-42 shares CL-1's assignee only (must never appear in the radius)
//
//   CLOPS-1 incident linked to CL-3, affects service A (tier 1)
//   CLOPS-2 incident matched by label only, affects service C (tier 3)
//   Service B (tier 2) DEPENDS_ON service A (Assets)

import {
  buildContextGraph
} from '../../src/modules/context-discovery/graph/graph-builder.js';


export const SERVICE_A = 'ari:cloud:graph::service/aaaa';
export const SERVICE_B = 'ari:cloud:graph::service/bbbb';
export const SERVICE_C = 'ari:cloud:graph::service/cccc';

export const PR_1 = 'ari:cloud:jira:site:pull-request/1';
export const PR_UNRELATED = 'ari:cloud:jira:site:pull-request/2';
export const REPO_1 = 'ari:cloud:jira:site:repository/1';


const DEV = { accountId: 'acc-dev', displayName: 'Dev One', active: true };
const OTHER = { accountId: 'acc-other', displayName: 'Dev Two', active: true };


function reference(key, summary, status) {
  return {
    id: `id-${key}`,
    key,
    summary,
    status,
    issueType: 'Task',
    priority: 'Medium'
  };
}


function rootLink(id, relationship, direction, target, type) {
  return { id, type, relationship, direction, target };
}


function traversed(key, summary, status, statusCategory, depth, path, assignee = OTHER) {
  return {
    id: `id-${key}`,
    key,
    summary,
    status,
    statusCategory,
    issueType: 'Task',
    priority: 'Medium',
    assignee,
    depth,
    path,
    collectionStatus: 'collected',
    linksAvailable: true,
    linkedIssues: []
  };
}


function relationship(linkId, sourceKey, targetKey, rel, direction, type) {
  return {
    id: `jira-link:${linkId}`,
    linkId,
    sourceKey,
    targetKey,
    type,
    relationship: rel,
    direction,
    evidence: { source: 'jira', issueKey: sourceKey, reference: linkId }
  };
}


export function buildFixtureSnapshot(mutate) {
  const rootLinks = [
    rootLink('1002', 'is blocked by', 'inward', reference('CL-2', 'Implement payment idempotency safeguards', 'In Progress'), 'Blocks'),
    rootLink('1005', 'is blocked by', 'inward', reference('CL-5', 'Add payment retry regression tests', 'To Do'), 'Blocks'),
    rootLink('1003', 'relates to', 'outward', reference('CL-3', 'Duplicate payment during network timeout', 'Done'), 'Relates'),
    rootLink('1004', 'relates to', 'outward', reference('CL-4', 'Update payment recovery documentation', 'To Do'), 'Relates'),
    rootLink('1006', 'blocks', 'outward', reference('CL-6', 'Roll out retry policy to checkout', 'In Progress'), 'Blocks')
  ];

  const snapshot = {
    schemaVersion: '1.0.0',
    issueKey: 'CL-1',
    generatedAt: '2026-12-11T00:00:00.000Z',
    status: 'partial',

    sources: {
      jira: { status: 'collected' },
      teamworkGraph: { status: 'collected' },
      dependencyTraversal: { status: 'collected' },
      confluence: { status: 'collected' },
      developmentContext: { status: 'collected' },
      jiraServiceManagement: { status: 'collected' }
    },

    context: {
      jira: {
        source: 'jira',
        issue: {
          id: 'id-CL-1',
          key: 'CL-1',
          summary: 'Modify payment retry mechanism',
          description: '',
          issueType: 'Task',
          status: 'In Progress',
          priority: 'High'
        },
        project: { id: 'p1', key: 'CL', name: 'ChangeLens Test' },
        people: { assignee: DEV, reporter: OTHER },
        labels: ['payments'],
        components: [{ id: 'c1', name: 'Payments API' }],
        releases: {
          fixVersions: [{ id: 'v1', name: '2026.12', released: false, archived: false, releaseDate: null }],
          affectedVersions: []
        },
        relationships: {
          parent: null,
          subtasks: [],
          linkedIssues: rootLinks
        },
        comments: { status: 'collected', items: [], total: 0, complete: true },
        unavailableFields: []
      },

      // CL-42 shares the assignee and nothing else.
      teamworkGraph: {
        source: 'teamworkGraph',
        status: 'collected',
        ownership: { accountId: DEV.accountId, displayName: DEV.displayName, teams: [] },
        assignedWork: [{ id: 'ari:cloud:jira:site:issue/42', key: 'CL-42', title: 'Unrelated onboarding tweak', status: null }],
        coverage: { assignedWorkComplete: true, teamsComplete: true }
      },

      issueGraph: null,

      dependencyTraversal: {
        rootKey: 'CL-1',
        status: 'collected',
        configuration: { maxDepth: 2, maxIssues: 20, concurrency: 4 },
        issues: [
          { key: 'CL-1', depth: 0, path: ['CL-1'], collectionStatus: 'collected' },
          traversed('CL-2', 'Implement payment idempotency safeguards', 'In Progress', 'indeterminate', 1, ['CL-1', 'CL-2']),
          traversed('CL-5', 'Add payment retry regression tests', 'To Do', 'new', 1, ['CL-1', 'CL-5']),
          traversed('CL-3', 'Duplicate payment during network timeout', 'Done', 'done', 1, ['CL-1', 'CL-3']),
          traversed('CL-4', 'Update payment recovery documentation', 'To Do', 'new', 1, ['CL-1', 'CL-4']),
          traversed('CL-6', 'Roll out retry policy to checkout', 'In Progress', 'indeterminate', 1, ['CL-1', 'CL-6']),
          traversed('CL-7', 'Upgrade payment gateway SDK', 'To Do', 'new', 2, ['CL-1', 'CL-2', 'CL-7']),
          traversed('CL-8', 'Enable retries for subscriptions', 'To Do', 'new', 2, ['CL-1', 'CL-6', 'CL-8'])
        ],
        relationships: [
          relationship('1002', 'CL-1', 'CL-2', 'is blocked by', 'inward', 'Blocks'),
          relationship('1005', 'CL-1', 'CL-5', 'is blocked by', 'inward', 'Blocks'),
          relationship('1003', 'CL-1', 'CL-3', 'relates to', 'outward', 'Relates'),
          relationship('1004', 'CL-1', 'CL-4', 'relates to', 'outward', 'Relates'),
          relationship('1006', 'CL-1', 'CL-6', 'blocks', 'outward', 'Blocks'),
          relationship('1007', 'CL-2', 'CL-7', 'is blocked by', 'inward', 'Blocks'),
          relationship('1008', 'CL-6', 'CL-8', 'blocks', 'outward', 'Blocks')
        ],
        warnings: [],
        statistics: { truncated: false }
      },

      confluence: {
        source: 'confluence',
        status: 'collected',
        documents: [
          { id: '500', type: 'DOCUMENT', title: 'Payment recovery runbook', explicitIssueMention: true, relationship: 'DOCUMENT_MENTIONS_ISSUE', webUrl: '/wiki/500' },
          { id: '501', type: 'DOCUMENT', title: 'Payments overview', explicitIssueMention: false, relationship: 'POTENTIALLY_RELATED_DOCUMENT', webUrl: '/wiki/501' }
        ]
      },

      developmentContext: {
        source: 'teamworkGraph',
        status: 'collected',
        pullRequests: [
          { id: PR_1, type: 'PULL_REQUEST', title: 'Retry backoff rework', displayId: '#12', status: 'OPEN', repositoryId: REPO_1, linkedIssues: ['CL-1'] },
          { id: PR_UNRELATED, type: 'PULL_REQUEST', title: 'Unrelated', displayId: '#13', status: 'MERGED', repositoryId: REPO_1, linkedIssues: ['CL-99'] }
        ],
        repositories: [
          { id: REPO_1, type: 'REPOSITORY', pullRequestIds: [PR_1, PR_UNRELATED] }
        ],
        warnings: []
      },

      jiraServiceManagement: {
        source: 'jiraServiceManagement',
        status: 'collected',
        incidents: [
          {
            id: 'id-CLOPS-1', key: 'CLOPS-1', type: 'INCIDENT',
            summary: 'Duplicate charges after gateway timeout',
            status: 'Resolved', statusCategory: 'done',
            affectedServiceIds: [SERVICE_A],
            linkedIssues: ['CL-3'],
            discovery: { relationship: 'EXPLICIT_INCIDENT_LINK', matchedLabels: [] }
          },
          {
            id: 'id-CLOPS-2', key: 'CLOPS-2', type: 'INCIDENT',
            summary: 'Ledger sync delay',
            status: 'Resolved', statusCategory: 'done',
            affectedServiceIds: [SERVICE_C],
            linkedIssues: [],
            discovery: { relationship: 'POTENTIALLY_RELATED_INCIDENT', matchedLabels: ['payments'] }
          }
        ],
        services: [
          { id: SERVICE_A, type: 'SERVICE', name: 'Payment Gateway', tier: 1, metadataStatus: 'collected', affectedIncidentKeys: ['CLOPS-1'] },
          { id: SERVICE_B, type: 'SERVICE', name: 'Checkout', tier: 2, metadataStatus: 'collected', affectedIncidentKeys: [] },
          { id: SERVICE_C, type: 'SERVICE', name: 'Ledger', tier: 3, metadataStatus: 'collected', affectedIncidentKeys: ['CLOPS-2'] }
        ],
        serviceDependencies: {
          source: 'assets',
          status: 'collected',
          relationships: [{
            id: JSON.stringify([SERVICE_B, SERVICE_A, 'DEPENDS_ON']),
            sourceServiceId: SERVICE_B,
            targetServiceId: SERVICE_A,
            sourceName: 'Checkout',
            targetName: 'Payment Gateway',
            type: 'DEPENDS_ON',
            direction: 'outbound',
            evidence: { source: 'assets', sourceObjectKey: 'SR-2', targetObjectKey: 'SR-1' }
          }],
          warnings: []
        },
        coverage: { projectKey: 'CLOPS', affectedServicesFieldAvailable: true },
        warnings: []
      },

      historicalKnowledge: null
    },

    warnings: [],
    validation: { status: 'valid' },
    persistence: { status: 'persisted', snapshotId: 'snapshot-001' }
  };

  // Let a test adjust the raw context before the graph is built.
  if (mutate) mutate(snapshot);

  snapshot.graph = buildContextGraph(snapshot);

  return snapshot;
}
