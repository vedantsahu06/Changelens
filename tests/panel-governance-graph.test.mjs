/**
 * M3 governance graph selectors: open obligations map to graph entities,
 * verified/waived ones are excluded, and unmapped open obligations stay
 * visible in a list.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  selectGovernanceGraphOverlay,
  selectUnmappedGovernanceObligations
} from '../static/hello-world/src/utils/governanceSelectors.js';


const graph = {
  rootId: 'issue:PAY-10',
  nodes: [
    { id: 'issue:PAY-10' },
    { id: 'issue:PAY-11' },
    { id: 'service:svc-1' }
  ],
  edges: [
    { id: 'e1', source: 'issue:PAY-10', target: 'issue:PAY-11' },
    { id: 'e2', source: 'issue:PAY-10', target: 'service:svc-1' }
  ]
};

const result = {
  data: {
    obligations: [
      {
        id: 'ob-open',
        title: 'Resolve blocking dependency',
        ruleName: 'Unresolved dependency',
        lifecycleStatus: 'REQUIRED',
        severity: 'high',
        entityIds: ['issue:PAY-11']
      },
      {
        id: 'ob-open-2',
        title: 'Review runbook',
        ruleName: 'Stale documentation',
        lifecycleStatus: 'IN_PROGRESS',
        severity: 'medium',
        entityIds: ['issue:PAY-11']
      },
      {
        id: 'ob-verified',
        title: 'Verified approval',
        lifecycleStatus: 'VERIFIED',
        severity: 'medium',
        entityIds: ['service:svc-1']
      },
      {
        id: 'ob-waived',
        title: 'Waived risk',
        lifecycleStatus: 'WAIVED',
        severity: 'high',
        entityIds: ['issue:PAY-10']
      },
      {
        id: 'ob-unmapped',
        title: 'Provide test evidence',
        ruleName: 'Missing validation evidence',
        lifecycleStatus: 'REQUIRED',
        severity: 'unknown',
        entityIds: []
      }
    ]
  }
};


test('maps only open obligations that reference graph entities', () => {
  const overlay = selectGovernanceGraphOverlay(result, graph);

  assert.deepEqual(overlay.highlightedNodeIds, ['issue:PAY-11']);
  assert.equal(overlay.annotations.length, 1);
  assert.equal(overlay.annotations[0].nodeId, 'issue:PAY-11');
  assert.match(overlay.annotations[0].label, /2 obligations/);
  assert.equal(overlay.annotations[0].severity, 'high');
  assert.deepEqual(overlay.highlightedEdgeIds, ['e1']);

  assert.equal(selectGovernanceGraphOverlay({ data: { obligations: [] } }, graph), null);
});


test('lists open obligations without a graph entity, excluding verified and waived', () => {
  const unmapped = selectUnmappedGovernanceObligations(result, graph);

  assert.deepEqual(unmapped.map(item => item.id), ['ob-unmapped']);
  assert.equal(unmapped[0].severityLabel, 'Unknown');
  assert.equal(unmapped[0].statusLabel, 'Required');
});
