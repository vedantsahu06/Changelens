/**
 * Hierarchical recursive graph expansion tests for the frontend graph model.
 *
 * These tests exercise the pure graphExpansion module used by ContextGraph:
 * levels, initial Levels 0 + 1 visibility, independent expansion/collapse,
 * shared nodes, cycles, hidden-edge filtering and no-op/error safety.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildExpansionGraph,
  initialExpandedIds,
  visibleNodeIds,
  selectVisibleGraph,
  hasChildren,
  nodeLevel,
  expansionIndicator,
  toggleNodeExpansion,
  filterFocusedGraph,
  withAncestors
} from '../static/hello-world/src/components/graph/graphExpansion.js';


const node = (id, extra = {}) => ({
  id,
  type: 'ISSUE',
  label: id,
  data: { summary: `Summary ${id}` },
  sources: ['jira'],
  ...extra
});

let edgeCounter = 0;

const edge = (source, target, extra = {}) => ({
  id: extra.id || `edge-${++edgeCounter}-${source}-${target}`,
  source,
  target,
  type: extra.type || 'ISSUE_LINK',
  label: extra.label || 'Relates to',
  evidence: extra.evidence || [{ source: 'jira', reference: null }],
  ...extra
});


function treeGraph() {
  const nodes = [
    node('R'),
    node('A'),
    node('B'),
    node('C'),
    node('A1'),
    node('A2'),
    node('A1a'),
    node('B1')
  ];

  const edges = [
    edge('R', 'A', { id: 'e-ra' }),
    edge('R', 'B', { id: 'e-rb' }),
    edge('R', 'C', { id: 'e-rc' }),
    edge('A', 'A1', { id: 'e-a-a1' }),
    edge('A', 'A2', { id: 'e-a-a2' }),
    edge('A1', 'A1a', { id: 'e-a1-a1a' }),
    edge('B', 'B1', { id: 'e-b-b1' })
  ];

  return { rootId: 'R', nodes, edges };
}


function stateFor(graph, expandedIds) {
  const expansion = buildExpansionGraph(graph);
  const visible = selectVisibleGraph(graph, expansion, expandedIds);
  return { expansion, visible };
}


function ids(visible) {
  return visible.nodes.map(item => item.id).sort();
}


function edgeIds(visible) {
  return visible.edges.map(item => item.id).sort();
}


test('Initial graph shows only Level 0 and Level 1 with correct indicators', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);
  const visible = selectVisibleGraph(graph, expansion, initial);

  assert.deepEqual([...initial], ['R']);
  assert.deepEqual(ids(visible), ['A', 'B', 'C', 'R']);
  assert.deepEqual(edgeIds(visible), ['e-ra', 'e-rb', 'e-rc']);

  // Levels are derived from relationships, not a fixed depth.
  assert.equal(nodeLevel(expansion, 'R'), 0);
  assert.equal(nodeLevel(expansion, 'A'), 1);
  assert.equal(nodeLevel(expansion, 'A1'), 2);
  assert.equal(nodeLevel(expansion, 'A1a'), 3);

  // Root starts expanded (-), level 1 branch nodes are collapsed (+),
  // and leaf C has no expansion control.
  assert.equal(expansionIndicator(expansion, initial, 'R'), 'minus');
  assert.equal(expansionIndicator(expansion, initial, 'A'), 'plus');
  assert.equal(expansionIndicator(expansion, initial, 'B'), 'plus');
  assert.equal(expansionIndicator(expansion, initial, 'C'), null);
  assert.equal(expansionIndicator(expansion, initial, 'A1'), 'plus');
  assert.equal(expansionIndicator(expansion, initial, 'A1a'), null);

  // The complete graph data is untouched and complete.
  assert.equal(graph.nodes.length, 8);
  assert.equal(graph.edges.length, 7);
});


test('Expanding a Level 1 node reveals only its direct Level 2 children', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);

  const result = toggleNodeExpansion(expansion, initial, 'A');

  assert.equal(result.changed, true);
  assert.equal(result.expanded, true);

  const visible = selectVisibleGraph(graph, expansion, result.expandedIds);
  assert.deepEqual(ids(visible), ['A', 'A1', 'A2', 'B', 'C', 'R']);
  assert.deepEqual(edgeIds(visible), ['e-a-a1', 'e-a-a2', 'e-ra', 'e-rb', 'e-rc']);

  assert.equal(expansionIndicator(expansion, result.expandedIds, 'A'), 'minus');
  assert.equal(expansionIndicator(expansion, result.expandedIds, 'A1'), 'plus');
  assert.equal(expansionIndicator(expansion, result.expandedIds, 'A2'), null);
  assert.equal(expansionIndicator(expansion, result.expandedIds, 'B'), 'plus');

  // Grandchild A1a is not revealed in the same action.
  assert.equal(visible.nodes.some(item => item.id === 'A1a'), false);
  assert.equal(visible.edges.some(item => item.id === 'e-a1-a1a'), false);
});


test('Expanding a Level 2 node reveals Level 3 without expanding other branches', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);

  const first = toggleNodeExpansion(expansion, initial, 'A');
  const second = toggleNodeExpansion(expansion, first.expandedIds, 'A1');
  const visible = selectVisibleGraph(graph, expansion, second.expandedIds);

  assert.deepEqual(ids(visible), ['A', 'A1', 'A1a', 'A2', 'B', 'C', 'R']);
  assert.ok(edgeIds(visible).includes('e-a1-a1a'));
  assert.equal(nodeLevel(expansion, 'A1a'), 3);

  // B is still collapsed; its child B1 remains hidden.
  assert.equal(second.expandedIds.has('B'), false);
  assert.equal(visible.nodes.some(item => item.id === 'B1'), false);
  assert.equal(expansionIndicator(expansion, second.expandedIds, 'B'), 'plus');
});


test('Recursive expansion works at arbitrary deeper levels without a fixed maximum', () => {
  const depth = 9;
  const nodes = [node('N0')];
  const edges = [];

  for (let index = 0; index < depth; index += 1) {
    nodes.push(node(`N${index + 1}`));
    edges.push(edge(`N${index}`, `N${index + 1}`, { id: `chain-${index}` }));
  }

  const graph = { rootId: 'N0', nodes, edges };
  const expansion = buildExpansionGraph(graph);
  let expanded = initialExpandedIds(expansion);

  assert.equal(nodeLevel(expansion, `N${depth}`), depth);

  // Root N0 is expanded from the initial state; expand N1..N8 to reveal N9.
  for (let index = 1; index < depth; index += 1) {
    const result = toggleNodeExpansion(expansion, expanded, `N${index}`);
    assert.equal(result.changed, true);
    expanded = result.expandedIds;
  }

  const visible = selectVisibleGraph(graph, expansion, expanded);
  assert.equal(visible.nodes.length, depth + 1);
  assert.equal(visible.edges.length, depth);
  assert.equal(visible.nodes.some(item => item.id === `N${depth}`), true);
});


test('Expanding one node does not expand another, and previous branches stay expanded', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);

  const expandedA = toggleNodeExpansion(expansion, initial, 'A');
  const afterA = selectVisibleGraph(graph, expansion, expandedA.expandedIds);

  // B and C are unchanged after expanding A.
  assert.equal(afterA.nodes.some(item => item.id === 'B1'), false);
  assert.equal(afterA.edges.some(item => item.id === 'e-b-b1'), false);

  const expandedB = toggleNodeExpansion(expansion, expandedA.expandedIds, 'B');
  const afterB = selectVisibleGraph(graph, expansion, expandedB.expandedIds);

  // B expanded, A branch remains expanded.
  assert.deepEqual(ids(afterB), ['A', 'A1', 'A2', 'B', 'B1', 'C', 'R']);
  assert.ok(edgeIds(afterB).includes('e-b-b1'));
  assert.ok(edgeIds(afterB).includes('e-a-a1'));

  // Expanding A1 later leaves B and B1 in place.
  const expandedA1 = toggleNodeExpansion(expansion, expandedB.expandedIds, 'A1');
  const afterA1 = selectVisibleGraph(graph, expansion, expandedA1.expandedIds);
  assert.deepEqual(ids(afterA1), ['A', 'A1', 'A1a', 'A2', 'B', 'B1', 'C', 'R']);
  assert.ok(edgeIds(afterA1).includes('e-b-b1'));
});


test('Collapsing a node hides all descendants and prunes hidden expansion state', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  let expanded = initialExpandedIds(expansion);

  expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
  expanded = toggleNodeExpansion(expansion, expanded, 'A1').expandedIds;
  expanded = toggleNodeExpansion(expansion, expanded, 'B').expandedIds;

  assert.ok(visibleNodeIds(expansion, expanded).has('A1a'));
  assert.ok(visibleNodeIds(expansion, expanded).has('B1'));

  const collapsed = toggleNodeExpansion(expansion, expanded, 'A');

  assert.equal(collapsed.changed, true);
  assert.equal(collapsed.expanded, false);

  const visible = selectVisibleGraph(graph, expansion, collapsed.expandedIds);

  // A remains; A1, A2 and A1a are hidden; B and B1 are untouched.
  assert.deepEqual(ids(visible), ['A', 'B', 'B1', 'C', 'R']);
  assert.deepEqual(edgeIds(visible), ['e-b-b1', 'e-ra', 'e-rb', 'e-rc']);

  assert.equal(collapsed.expandedIds.has('A'), false);
  assert.equal(collapsed.expandedIds.has('A1'), false, 'hidden descendant state removed');
  assert.equal(collapsed.expandedIds.has('B'), true, 'unrelated expanded branch kept');
  assert.equal(expansionIndicator(expansion, collapsed.expandedIds, 'A'), 'plus');

  // Re-expanding A reveals its direct children only (A1a stays hidden).
  const reexpanded = toggleNodeExpansion(expansion, collapsed.expandedIds, 'A');
  const afterReexpand = selectVisibleGraph(graph, expansion, reexpanded.expandedIds);
  assert.deepEqual(ids(afterReexpand), ['A', 'A1', 'A2', 'B', 'B1', 'C', 'R']);
  assert.equal(afterReexpand.nodes.some(item => item.id === 'A1a'), false);
  assert.equal(afterReexpand.edges.some(item => item.id === 'e-a1-a1a'), false);
  assert.equal(reexpanded.expandedIds.has('A1'), false);
});


test('Shared nodes are shown once with all incoming relationships preserved', () => {
  const nodes = [
    node('R'),
    node('A'),
    node('B'),
    node('S'),
    node('D')
  ];

  const edges = [
    edge('R', 'A', { id: 'e-ra' }),
    edge('R', 'B', { id: 'e-rb' }),
    edge('A', 'S', { id: 'e-a-s' }),
    edge('B', 'S', { id: 'e-b-s' }),
    edge('S', 'D', { id: 'e-s-d' })
  ];

  const graph = { rootId: 'R', nodes, edges };
  const expansion = buildExpansionGraph(graph);
  let expanded = initialExpandedIds(expansion);

  assert.deepEqual(expansion.parentsById.get('S').sort(), ['A', 'B']);

  expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
  let visible = selectVisibleGraph(graph, expansion, expanded);

  assert.equal(visible.nodes.filter(item => item.id === 'S').length, 1);
  assert.ok(visible.edges.some(item => item.id === 'e-a-s'));

  // Expanding B finds S already visible: no duplicate entity, and the
  // newly revealed B -> S relationship is visible too.
  expanded = toggleNodeExpansion(expansion, expanded, 'B').expandedIds;
  visible = selectVisibleGraph(graph, expansion, expanded);

  assert.equal(visible.nodes.filter(item => item.id === 'S').length, 1);
  assert.equal(new Set(visible.nodes.map(item => item.id)).size, visible.nodes.length);
  assert.deepEqual(
    visible.edges.filter(item => item.target === 'S').map(item => item.id).sort(),
    ['e-a-s', 'e-b-s']
  );

  // Expanding S reveals D once; collapsing A keeps the shared B path and D.
  expanded = toggleNodeExpansion(expansion, expanded, 'S').expandedIds;
  const collapsedA = toggleNodeExpansion(expansion, expanded, 'A');

  visible = selectVisibleGraph(graph, expansion, collapsedA.expandedIds);
  assert.equal(visible.nodes.some(item => item.id === 'S'), true);
  assert.equal(visible.nodes.some(item => item.id === 'D'), true);
  assert.ok(edgeIds(visible).includes('e-b-s'));
  assert.ok(edgeIds(visible).includes('e-s-d'));
  // A and S are both still visible (A is a root child, S through B), so
  // their valid relationship remains edge-visible; only hidden endpoints
  // remove an edge.
  assert.equal(edgeIds(visible).includes('e-a-s'), true);
  assert.equal(collapsedA.expandedIds.has('A'), false);
  assert.equal(collapsedA.expandedIds.has('S'), true, 'shared visible branch state kept');
});


test('Cycles terminate, preserve valid cycle edges and never duplicate nodes', () => {
  const nodes = [node('R'), node('A'), node('B')];
  const edges = [
    edge('R', 'A', { id: 'e-ra' }),
    edge('A', 'B', { id: 'e-ab' }),
    edge('B', 'A', { id: 'e-ba' }),
    edge('A', 'R', { id: 'e-ar' })
  ];
  const graph = { rootId: 'R', nodes, edges };
  const expansion = buildExpansionGraph(graph);

  let expanded = initialExpandedIds(expansion);
  expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
  expanded = toggleNodeExpansion(expansion, expanded, 'B').expandedIds;

  const visible = selectVisibleGraph(graph, expansion, expanded);

  assert.deepEqual(ids(visible), ['A', 'B', 'R']);
  assert.equal(visible.nodes.length, new Set(visible.nodes.map(item => item.id)).size);
  assert.deepEqual(edgeIds(visible), ['e-ab', 'e-ar', 'e-ba', 'e-ra']);
  assert.equal(nodeLevel(expansion, 'A'), 1);
  assert.equal(nodeLevel(expansion, 'B'), 2);

  // Toggling leaves/ancestors repeatedly cannot create endless entries.
  const repeated = toggleNodeExpansion(expansion, expanded, 'B');
  assert.equal(repeated.expandedIds.has('B'), false);
  assert.ok(repeated.visibleIds.has('A'));
  // B remains visible as A's direct child; collapsing only removes B's own
  // expansion state (and any descendants it alone revealed).
  assert.ok(repeated.visibleIds.has('B'));
});


test('Hidden edges are never selected and properties/IDs of visible data are preserved', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);

  const initialVisible = selectVisibleGraph(graph, expansion, initial);
  assert.equal(initialVisible.edges.some(item => item.source === 'A'), false);
  assert.equal(initialVisible.edges.some(item => item.source === 'A1'), false);

  const expanded = toggleNodeExpansion(expansion, initial, 'A').expandedIds;
  const visible = selectVisibleGraph(graph, expansion, expanded);

  // Node and edge objects are the original references with their metadata.
  const nodeA = visible.nodes.find(item => item.id === 'A');
  assert.equal(nodeA, graph.nodes.find(item => item.id === 'A'));
  const edgeAS = visible.edges.find(item => item.id === 'e-a-a1');
  assert.equal(edgeAS, graph.edges.find(item => item.id === 'e-a-a1'));
  assert.deepEqual(edgeAS.evidence, [{ source: 'jira', reference: null }]);

  // Edge A1 -> A1a stays hidden until A1 is expanded.
  assert.equal(visible.edges.some(item => item.id === 'e-a1-a1a'), false);
  assert.equal(visible.edges.every(item =>
    visible.nodes.some(nodeItem => nodeItem.id === item.source) &&
    visible.nodes.some(nodeItem => nodeItem.id === item.target)
  ), true);

  // Other node properties (governance/risk metadata style fields) survive.
  const metadataGraph = {
    rootId: 'R',
    nodes: [
      node('R', { governance: { state: 'open' }, risk: { level: 'high' } }),
      node('A', { evidenceRefs: ['e1'], detail: { owner: 'team-a' } })
    ],
    edges: [edge('R', 'A', { id: 'meta-edge', governance: { obligation: 'x' } })]
  };
  const metaExpansion = buildExpansionGraph(metadataGraph);
  const metaVisible = selectVisibleGraph(metadataGraph, metaExpansion, initialExpandedIds(metaExpansion));
  assert.deepEqual(metaVisible.nodes.find(item => item.id === 'R').governance, { state: 'open' });
  assert.deepEqual(metaVisible.nodes.find(item => item.id === 'A').evidenceRefs, ['e1']);
  assert.deepEqual(metaVisible.edges[0].governance, { obligation: 'x' });
});


test('Leaves have no expansion control and expanding a leaf is a no-op', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const initial = initialExpandedIds(expansion);

  assert.equal(hasChildren(expansion, 'C'), false);
  assert.equal(hasChildren(expansion, 'A2'), false);
  assert.equal(expansionIndicator(expansion, initial, 'C'), null);

  const leaf = toggleNodeExpansion(expansion, initial, 'C');
  assert.equal(leaf.changed, false);
  assert.deepEqual([...leaf.expandedIds], [...initial]);
  assert.deepEqual(ids(selectVisibleGraph(graph, expansion, leaf.expandedIds)), ['A', 'B', 'C', 'R']);

  // Unknown IDs and malformed/empty graphs fail safely.
  const unknown = toggleNodeExpansion(expansion, initial, 'DOES-NOT-EXIST');
  assert.equal(unknown.changed, false);

  const emptyExpansion = buildExpansionGraph({ rootId: 'X', nodes: [], edges: [] });
  const emptyVisible = selectVisibleGraph({ rootId: 'X', nodes: [], edges: [] }, emptyExpansion, new Set());
  assert.deepEqual(emptyVisible.nodes, []);
  assert.deepEqual(emptyVisible.edges, []);
});


test('Repeated expand/collapse cycles never duplicate nodes or edges', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  let expanded = initialExpandedIds(expansion);

  for (let cycle = 0; cycle < 4; cycle += 1) {
    expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
    let visible = selectVisibleGraph(graph, expansion, expanded);
    assert.equal(new Set(visible.nodes.map(item => item.id)).size, visible.nodes.length);
    assert.equal(new Set(visible.edges.map(item => item.id)).size, visible.edges.length);

    expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
    visible = selectVisibleGraph(graph, expansion, expanded);
    assert.equal(new Set(visible.nodes.map(item => item.id)).size, visible.nodes.length);
    assert.equal(visible.nodes.length, 4);
  }
});


test('Large graphs only select the visible levels, not hidden descendants', () => {
  const branches = 6;
  const depth = 12;
  const nodes = [node('R')];
  const edges = [];

  for (let branch = 0; branch < branches; branch += 1) {
    let parent = 'R';
    for (let level = 1; level <= depth; level += 1) {
      const id = `B${branch}-L${level}`;
      nodes.push(node(id));
      edges.push(edge(parent, id, { id: `edge-${id}` }));
      parent = id;
    }
  }

  const graph = { rootId: 'R', nodes, edges };
  const expansion = buildExpansionGraph(graph);
  const visible = selectVisibleGraph(graph, expansion, initialExpandedIds(expansion));

  assert.equal(graph.nodes.length, 1 + branches * depth);
  assert.equal(visible.nodes.length, 1 + branches);
  assert.equal(visible.edges.length, branches);
  assert.equal(visible.nodes.some(item => item.id.includes('L2')), false);
  assert.equal(visible.edges.some(item => item.id.includes('L2')), false);
});


test('Nodes connected only by an incoming edge remain expandable through a reachable parent', () => {
  const nodes = [node('R'), node('P'), node('W')];
  // P is a direct child of R; W points into P rather than out of it.
  const edges = [
    edge('R', 'P', { id: 'e-rp' }),
    edge('W', 'P', { id: 'e-wp' })
  ];
  const graph = { rootId: 'R', nodes, edges };
  const expansion = buildExpansionGraph(graph);

  assert.equal(nodeLevel(expansion, 'P'), 1);
  assert.equal(nodeLevel(expansion, 'W'), 2);
  assert.ok(expansion.childrenById.get('P').includes('W'));

  // Initial Level 0 + 1 does not render W.
  let visible = selectVisibleGraph(graph, expansion, initialExpandedIds(expansion));
  assert.deepEqual(ids(visible), ['P', 'R']);

  // Expanding P reveals W and the existing W -> P relationship.
  const expanded = toggleNodeExpansion(expansion, initialExpandedIds(expansion), 'P').expandedIds;
  visible = selectVisibleGraph(graph, expansion, expanded);
  assert.deepEqual(ids(visible), ['P', 'R', 'W']);
  assert.deepEqual(edgeIds(visible), ['e-rp', 'e-wp']);
});


test('Focused overlay keeps the hierarchy path to deep highlighted nodes', () => {
  const nodes = [node('R'), node('A'), node('B'), node('C')];
  const edges = [
    edge('R', 'A', { id: 'e-ra' }),
    edge('R', 'C', { id: 'e-rc' }),
    edge('A', 'B', { id: 'e-ab' })
  ];
  const graph = { rootId: 'R', nodes, edges };
  const expansion = buildExpansionGraph(graph);

  const ancestors = withAncestors(expansion, ['B']);
  assert.deepEqual([...ancestors].sort(), ['A', 'B', 'R']);

  // At initial Level 0 + 1 only, B is hidden; its Level 1 ancestor A stays
  // available so the user can expand the path.
  let expanded = initialExpandedIds(expansion);
  let visible = selectVisibleGraph(graph, expansion, expanded);
  let focused = filterFocusedGraph(visible, expansion, ['B']);
  assert.deepEqual(ids(focused), ['A', 'R']);
  assert.equal(edgeIds(focused).includes('e-ab'), false);

  // After expanding A, the focused view shows the path and highlighted B.
  expanded = toggleNodeExpansion(expansion, expanded, 'A').expandedIds;
  visible = selectVisibleGraph(graph, expansion, expanded);
  focused = filterFocusedGraph(visible, expansion, ['B']);
  assert.deepEqual(ids(focused), ['A', 'B', 'R']);
  assert.deepEqual(edgeIds(focused).sort(), ['e-ab', 'e-ra']);
});


test('Invalid expansion requests leave the existing visible graph unchanged', () => {
  const graph = treeGraph();
  const expansion = buildExpansionGraph(graph);
  const expanded = initialExpandedIds(expansion);
  const before = selectVisibleGraph(graph, expansion, expanded);

  const attempts = [
    toggleNodeExpansion(expansion, expanded, 'unknown'),
    toggleNodeExpansion(expansion, expanded, 'C'),
    toggleNodeExpansion(null, expanded, 'A')
  ];

  for (const attempt of attempts) {
    assert.equal(attempt.changed, false);
    const after = selectVisibleGraph(graph, expansion, attempt.expandedIds);
    assert.deepEqual(ids(after), ids(before));
    assert.deepEqual(edgeIds(after), edgeIds(before));
  }

  // Invalid edge endpoints are ignored without throwing or losing valid data.
  const malformed = {
    rootId: 'R',
    nodes: [node('R'), node('A')],
    edges: [
      edge('R', 'A', { id: 'valid' }),
      edge('R', 'MISSING', { id: 'invalid-target' }),
      edge('R', 'R', { id: 'self-loop' })
    ]
  };
  const malformedExpansion = buildExpansionGraph(malformed);
  const malformedVisible = selectVisibleGraph(
    malformed,
    malformedExpansion,
    initialExpandedIds(malformedExpansion)
  );
  assert.deepEqual(ids(malformedVisible), ['A', 'R']);
  assert.deepEqual(edgeIds(malformedVisible), ['valid']);
});
