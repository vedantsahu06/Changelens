/**
 * Synthetic M0 snapshot and M1 / M2 results for M3 governance tests.
 *
 * Each governance rule has inputs that should and should not trigger it:
 *   dependencies   DEP-1 (direct, unresolved), DEP-2 (resolved),
 *                  DEP-3 (transitive, unresolved)
 *   history        OPS-1 historical incident with a prevention check;
 *                  OPS-5 a downstream record (never a past incident);
 *                  OPS-9 a past incident with no prevention check
 *   cross-team     svc-pay (another team, with a change approver),
 *                  svc-own (the assignee's team), svc-pot (potential
 *                  association only), svc-x (owner unknown)
 *   documentation  100 stale runbook, 101 current architecture page,
 *                  102 non-operational page, 103 not linked to the change,
 *                  104 operations page with unknown revision date
 *   validation     one pull request (code change)
 */

export const NOW = '2026-06-01T00:00:00.000Z';

export const ROOT = { id: '10001', key: 'CHG-1', projectId: '10000', projectKey: 'CHG' };

export const PEOPLE = {
  assignee: { accountId: 'acc-assignee', displayName: 'Asha Assignee' },
  reporter: { accountId: 'acc-reporter', displayName: 'Rex Reporter' },
  dependencyOwner: { accountId: 'acc-dep', displayName: 'Dee Dependency' },
  approver: { accountId: 'acc-approver', displayName: 'Ann Approver' }
};


export function governanceSnapshot(overrides = {}) {
  return {
    schemaVersion: '1.0.0',
    generatedAt: NOW,
    context: {
      jira: {
        issue: { id: ROOT.id, key: ROOT.key, summary: 'Change payment retries' },
        project: { id: ROOT.projectId, key: ROOT.projectKey, name: 'Change' },
        people: { assignee: PEOPLE.assignee, reporter: PEOPLE.reporter }
      },
      teamworkGraph: {
        status: 'collected',
        ownership: {
          accountId: PEOPLE.assignee.accountId,
          displayName: PEOPLE.assignee.displayName,
          teams: [{ id: 'team-core', name: 'Core' }]
        }
      },
      confluence: {
        status: 'collected',
        documents: [
          { id: '100', title: 'Payments runbook', explicitIssueMention: true, updatedAt: '2025-01-01T00:00:00.000Z' },
          { id: '101', title: 'Architecture overview', explicitIssueMention: true, updatedAt: '2026-05-01T00:00:00.000Z' },
          { id: '102', title: 'Team lunch notes', explicitIssueMention: true, updatedAt: '2024-01-01T00:00:00.000Z' },
          { id: '103', title: 'Design document', explicitIssueMention: false, updatedAt: '2024-01-01T00:00:00.000Z' },
          { id: '104', title: 'Operations guide', explicitIssueMention: true, updatedAt: null }
        ]
      },
      developmentContext: { status: 'collected', pullRequests: [], repositories: [] },
      jiraServiceManagement: {
        status: 'collected',
        services: [
          {
            id: 'svc-pay',
            name: 'Payments',
            owner: { id: 'team-pay', name: 'Payments Team' },
            changeApprovers: [PEOPLE.approver]
          },
          { id: 'svc-own', name: 'Ledger', owner: { id: 'team-core', name: 'Core' } },
          { id: 'svc-pot', name: 'Reporting', owner: { id: 'team-z', name: 'Reporting Team' } }
        ]
      }
    },
    ...overrides
  };
}


export function governanceM1(overrides = {}) {
  return {
    module: 'M1',
    status: 'completed',
    snapshotId: 'snap-1',
    summary: { rootIssueKey: ROOT.key, footprint: { unreleasedReleases: 0 } },
    findings: [
      { id: 'm1:prerequisite:DEP-1', title: 'DEP-1', severity: 'high', evidenceRefs: ['evidence:jira-issue:DEP-1'] },
      { id: 'm1:service:svc-pay', title: 'Payments', severity: 'high', evidenceRefs: ['evidence:service:svc-pay'] }
    ],
    evidence: [
      { id: 'evidence:service:svc-pay' },
      { id: 'evidence:confluence-document:100' }
    ],
    limitations: [],
    data: {
      blockers: [
        {
          key: 'DEP-1', nodeId: 'issue:DEP-1', summary: 'Upgrade gateway SDK', status: 'In Progress',
          statusCategory: 'indeterminate', state: 'unresolved', direct: true, hops: 1, path: ['DEP-1'], severity: 'high'
        },
        {
          key: 'DEP-2', nodeId: 'issue:DEP-2', summary: 'Done work', status: 'Done',
          statusCategory: 'done', state: 'resolved', direct: true, hops: 1, path: ['DEP-2'], severity: 'high'
        },
        {
          key: 'DEP-3', nodeId: 'issue:DEP-3', summary: 'Transitive work', status: 'To Do',
          statusCategory: 'new', state: 'unresolved', direct: false, hops: 2, path: ['DEP-1', 'DEP-3'], severity: 'medium'
        }
      ],
      services: [
        { id: 'svc-pay', nodeId: 'service:svc-pay', name: 'Payments', classification: 'inferred', severity: 'high' },
        { id: 'svc-own', nodeId: 'service:svc-own', name: 'Ledger', classification: 'inferred', severity: 'high' },
        { id: 'svc-pot', nodeId: 'service:svc-pot', name: 'Reporting', classification: 'potential', severity: 'high' },
        { id: 'svc-x', nodeId: 'service:svc-x', name: 'Mystery', classification: 'inferred', severity: 'medium' }
      ],
      footprint: {
        pullRequests: [{ id: 'pr-1', title: 'Retry with backoff' }],
        repositories: [],
        documents: [{ id: '100', title: 'Payments runbook' }],
        components: [],
        releases: []
      },
      stakeholders: [{ ...PEOPLE.dependencyOwner, issueKeys: ['DEP-1'] }]
    },
    ...overrides
  };
}


export function governanceM2(overrides = {}) {
  return {
    module: 'M2',
    status: 'completed',
    snapshotId: 'snap-1',
    summary: {},
    findings: [
      {
        id: 'M2:finding:ops-1', category: 'previous-incident', severity: 'high',
        title: 'Previous incident OPS-1: duplicate charges', description: 'Retries duplicated charges.',
        preventionCheckIds: ['M2:prevention:retry'], evidenceRefs: ['M2:evidence:issue:OPS-1'],
        graphNodeIds: ['issue:OPS-1']
      },
      {
        id: 'M2:finding:ops-5', category: 'recurrence-alert', severity: 'high',
        title: 'Downstream alert OPS-5', preventionCheckIds: ['M2:prevention:timeout'],
        evidenceRefs: ['M2:evidence:issue:OPS-5']
      },
      {
        id: 'M2:finding:ops-9', category: 'previous-incident', severity: 'medium',
        title: 'Previous incident OPS-9', description: 'Gateway timeouts.',
        evidenceRefs: ['M2:evidence:issue:OPS-9'], graphNodeIds: ['issue:OPS-9']
      },
      {
        id: 'M2:finding:ops-11', category: 'prior-failure', severity: 'low',
        title: 'Minor failure OPS-11', evidenceRefs: ['M2:evidence:issue:OPS-11']
      }
    ],
    evidence: [],
    limitations: [],
    data: {
      historicalMatches: [
        { key: 'OPS-1', recordClass: 'HISTORICAL' },
        { key: 'OPS-5', recordClass: 'DOWNSTREAM' },
        { key: 'OPS-9', recordClass: 'HISTORICAL' }
      ],
      preventionChecks: [
        {
          id: 'M2:prevention:retry', mechanism: 'retry', mechanismLabel: 'retry behaviour',
          title: 'Retry policy test', check: 'Test that retries do not duplicate charges.',
          expectedEvidence: 'A passing retry regression test run.', sourceRecordKeys: ['OPS-1'],
          evidenceRefs: ['M2:evidence:issue:OPS-1'], coverage: { status: 'no-evidence-found', workItems: [] }
        },
        {
          id: 'M2:prevention:timeout', mechanism: 'timeout', title: 'Timeout test',
          check: 'Test timeouts.', sourceRecordKeys: ['OPS-5'], coverage: { status: 'no-evidence-found' }
        }
      ]
    },
    ...overrides
  };
}
