// Run with: npm test -- --watchAll=false   (inside static/hello-world)

import {
  selectOverview,
  selectBlastRadius
} from './contextSelectors';


function baseSnapshot() {
  return {
    context: {
      jira: {
        issue: { key: 'CL-1', summary: 'Change' },
        relationships: {
          linkedIssues: [{
            id: '1002',
            relationship: 'is blocked by',
            target: { key: 'CL-2', summary: 'Blocker', status: 'In Progress' }
          }]
        }
      },
      dependencyTraversal: null,
      jiraServiceManagement: null,
      historicalKnowledge: null
    },
    validation: { status: 'valid' }
  };
}


function m1Result(overrides = {}) {
  return {
    module: 'M1',
    status: 'completed',
    summary: {
      impactSeverity: 'high',
      coverage: 'complete',
      blockers: {
        direct: { total: 1, unresolved: 1, unknown: 0, resolved: 0 },
        transitive: { total: 2, unresolved: 1, unknown: 1, resolved: 0 }
      }
    },
    data: {
      blockers: [
        { key: 'CL-2', summary: 'Blocker', status: 'In Progress', statusCategory: 'indeterminate', state: 'unresolved', direct: true },
        { key: 'CL-7', summary: 'Upstream', status: 'To Do', statusCategory: 'new', state: 'unresolved', direct: false }
      ]
    },
    findings: [
      { id: 'm1:prerequisite:CL-2', category: 'direct-blocker', severity: 'high', title: 'Direct blocker: CL-2', description: 'd', evidenceRefs: ['evidence:jira-link:1002'] },
      { id: 'm1:prerequisite:CL-7', category: 'transitive-blocker', severity: 'medium', title: 'Transitive blocker: CL-7', description: 'd', evidenceRefs: [] },
      { id: 'm1:service:x', category: 'service', severity: 'unknown', title: 'Service', description: 'd', evidenceRefs: [] },
      { id: 'm1:dependent:CL-8', category: 'transitive-dependent', severity: 'low', title: 'Low', description: 'd', evidenceRefs: [] },
      { id: 'm1:footprint:code', category: 'code-footprint', severity: 'informational', title: 'Code', description: 'd', evidenceRefs: [] }
    ],
    ...overrides
  };
}


test('Falls back to M0 blockers when M1 is unavailable', () => {
  const overview = selectOverview(baseSnapshot());

  expect(overview.blastRadiusAvailable).toBe(false);
  expect(overview.directBlockers.map(blocker => blocker.key)).toEqual(['CL-2']);

  // Status category is unknown in M0 references, so it is unverified.
  expect(overview.metrics.unknownBlockers).toBe(1);
  expect(overview.metrics.transitiveBlockers).toBeNull();
  expect(overview.metrics.impactSeverity).toBeNull();
  expect(overview.findings.map(finding => finding.id)).toEqual(['unknown-blocker:CL-2']);
});


test('Uses M1 blockers, metrics and decision-relevant findings', () => {
  const snapshot = baseSnapshot();
  snapshot.analysis = { modules: { M1: m1Result() } };

  const overview = selectOverview(snapshot);

  expect(overview.blastRadiusAvailable).toBe(true);

  expect(overview.directBlockers).toEqual([{
    key: 'CL-2',
    summary: 'Blocker',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    resolved: false
  }]);

  expect(overview.metrics.unresolvedBlockers).toBe(1);
  expect(overview.metrics.transitiveBlockers).toBe(2);
  expect(overview.metrics.impactSeverity).toBe('high');

  // Low and informational findings are left to the Graph and Evidence tabs.
  expect(overview.findings.map(finding => [finding.id, finding.severity])).toEqual([
    ['m1:prerequisite:CL-2', 'danger'],
    ['m1:prerequisite:CL-7', 'warning'],
    ['m1:service:x', 'warning']
  ]);

  expect(overview.findings[2].evidenceCategory).toBe('infrastructure');
});


test('Ignores M1 results that are not usable', () => {
  for (const status of ['failed', 'not_executed', 'not_implemented']) {
    const snapshot = baseSnapshot();
    snapshot.analysis = { modules: { M1: m1Result({ status }) } };

    expect(selectBlastRadius(snapshot)).toBeNull();
    expect(selectOverview(snapshot).blastRadiusAvailable).toBe(false);
  }
});


test('Unknown M1 blocker state stays unverified', () => {
  const snapshot = baseSnapshot();
  const result = m1Result();

  result.data.blockers[0] = {
    ...result.data.blockers[0],
    state: 'unknown',
    statusCategory: null
  };

  snapshot.analysis = { modules: { M1: result } };

  const overview = selectOverview(snapshot);

  expect(overview.metrics.unknownBlockers).toBe(1);
  expect(overview.metrics.unresolvedBlockers).toBe(0);
});
