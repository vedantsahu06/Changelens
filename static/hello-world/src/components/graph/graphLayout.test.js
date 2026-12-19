// Run with: npm test -- --watchAll=false   (inside static/hello-world)

import {
  buildGraphLayout,
  buildIncrementalLayout,
  findFreePositionNearParent,
  RELATIONSHIP_STYLES
} from './graphLayout';
import {
  buildExpansionGraph,
  initialExpandedIds,
  toggleNodeExpansion,
  selectVisibleGraph
} from './graphExpansion';

// @xyflow/react ships as ESM, which CRA's Jest does not transform; the
// layout only needs the MarkerType enum from it.
jest.mock('@xyflow/react', () => ({
  MarkerType: { ArrowClosed: 'arrowclosed' }
}));


const node = (id, type = 'ISSUE') => ({
  id,
  type,
  label: id,
  data: {},
  sources: ['jira']
});

const edge = (source, target, type, label = type) => ({
  id: JSON.stringify([source, target, type, label]),
  source,
  target,
  type,
  label,
  evidence: [{ source: 'jira', reference: null }]
});


test('Wraps large groups instead of one long row or column', () => {
  const people = Array.from({ length: 17 }, (_, i) => node(`person:${i}`, 'PERSON'));
  const related = Array.from({ length: 12 }, (_, i) => node(`issue:R-${i}`));

  const layout = buildGraphLayout({
    rootId: 'issue:ROOT',
    nodes: [node('issue:ROOT'), ...people, ...related],
    edges: [
      ...people.map(person => edge('issue:ROOT', person.id, 'ASSIGNED_TO')),
      ...related.map(item => edge('issue:ROOT', item.id, 'ISSUE_LINK', 'relates to'))
    ]
  });

  const positions = role =>
    layout.nodes
      .filter(item => item.data.role === role)
      .map(item => item.position);

  const countBy = (values, key) => {
    const counts = new Map();
    values.forEach(value => counts.set(value[key], (counts.get(value[key]) || 0) + 1));
    return Array.from(counts.values());
  };

  // Ownership: rows of at most 4 cards.
  const ownership = positions('ownership');
  expect(ownership).toHaveLength(17);
  expect(Math.max(...countBy(ownership, 'y'))).toBeLessThanOrEqual(4);

  // Related: columns of at most 5 cards.
  const relatedPositions = positions('related');
  expect(relatedPositions).toHaveLength(12);
  expect(Math.max(...countBy(relatedPositions, 'x'))).toBeLessThanOrEqual(5);

  // No two cards share a position.
  const keys = layout.nodes.map(item => `${item.position.x},${item.position.y}`);
  expect(new Set(keys).size).toBe(keys.length);
});


test('Gives each relationship category its own colour', () => {
  const layout = buildGraphLayout({
    rootId: 'issue:ROOT',
    nodes: [
      node('issue:ROOT'),
      node('issue:B'),
      node('issue:INC', 'INCIDENT'),
      node('external:pr', 'PULL_REQUEST'),
      node('document:confluence:1', 'DOCUMENT'),
      node('person:a', 'PERSON')
    ],
    edges: [
      edge('issue:ROOT', 'issue:B', 'ISSUE_LINK', 'is blocked by'),
      edge('issue:ROOT', 'issue:INC', 'LINKED_INCIDENT'),
      edge('issue:ROOT', 'external:pr', 'LINKED_PULL_REQUEST'),
      edge('issue:ROOT', 'document:confluence:1', 'DOCUMENT_MENTIONS_ISSUE'),
      edge('issue:ROOT', 'person:a', 'ASSIGNED_TO')
    ]
  });

  const categoryOf = target =>
    layout.edges.find(item => item.source === target || item.target === target).data.category;

  expect(categoryOf('issue:B')).toBe('blocking');
  expect(categoryOf('issue:INC')).toBe('operational');
  expect(categoryOf('external:pr')).toBe('development');
  expect(categoryOf('document:confluence:1')).toBe('documentation');
  expect(categoryOf('person:a')).toBe('ownership');

  // Blocking edges point from the blocker to the blocked change.
  const blocking = layout.edges.find(item => item.data.category === 'blocking');
  expect([blocking.source, blocking.target]).toEqual(['issue:B', 'issue:ROOT']);

  // Every edge is drawn in its category colour.
  for (const item of layout.edges) {
    expect(item.style.stroke).toBe(RELATIONSHIP_STYLES[item.data.category].color);
  }

  const colours = Object.values(RELATIONSHIP_STYLES).map(style => style.color);
  expect(new Set(colours).size).toBe(colours.length);
});


test('Lays transitive blockers out upstream of the blocker they block', () => {
  // CL-6 blocks CL-2; CL-2 and CL-5 block CL-1 (the change).
  const layout = buildGraphLayout({
    rootId: 'issue:CL-1',
    nodes: ['CL-1', 'CL-2', 'CL-5', 'CL-6'].map(key => node(`issue:${key}`)),
    edges: [
      edge('issue:CL-1', 'issue:CL-2', 'ISSUE_LINK', 'is blocked by'),
      edge('issue:CL-1', 'issue:CL-5', 'ISSUE_LINK', 'is blocked by'),
      edge('issue:CL-2', 'issue:CL-6', 'ISSUE_LINK', 'is blocked by')
    ]
  });

  const x = id => layout.nodes.find(item => item.id === id).position.x;

  // Chain reads left to right: CL-6 -> CL-2 -> CL-1.
  expect(x('issue:CL-6')).toBeLessThan(x('issue:CL-2'));
  expect(x('issue:CL-2')).toBeLessThan(x('issue:CL-1'));

  // The CL-6 -> CL-2 edge leaves CL-6 on the right and enters CL-2 on the
  // left, so it never crosses the root card.
  const chainEdge = layout.edges.find(item => item.source === 'issue:CL-6');
  expect(chainEdge.target).toBe('issue:CL-2');
  expect(chainEdge.sourceHandle).toMatch(/^right-source-/);
  expect(chainEdge.targetHandle).toMatch(/^left-target-/);
});


function expansionTree() {
  const root = node('issue:ROOT');
  const a = node('issue:A');
  const b = node('issue:B');
  const c = node('issue:C');
  const a1 = node('issue:A1');
  const a2 = node('issue:A2');
  const a1a = node('issue:A1a');

  return {
    rootId: 'issue:ROOT',
    nodes: [root, a, b, c, a1, a2, a1a],
    edges: [
      edge('issue:ROOT', 'issue:A', 'ISSUE_LINK', 'relates to'),
      edge('issue:ROOT', 'issue:B', 'ISSUE_LINK', 'relates to'),
      edge('issue:ROOT', 'issue:C', 'ISSUE_LINK', 'relates to'),
      edge('issue:A', 'issue:A1', 'ISSUE_LINK', 'relates to'),
      edge('issue:A', 'issue:A2', 'ISSUE_LINK', 'relates to'),
      edge('issue:A1', 'issue:A1a', 'ISSUE_LINK', 'relates to')
    ]
  };
}


function expectNoOverlap(nodes) {
  const WIDTH = 240 + 8;
  const HEIGHT = 170 + 8;

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const first = nodes[i].position;
      const second = nodes[j].position;
      const overlaps =
        Math.abs(first.x - second.x) < WIDTH &&
        Math.abs(first.y - second.y) < HEIGHT;
      expect(overlaps).toBe(false);
    }
  }
}


test('Incremental expansion preserves existing positions and places direct children near their parent', () => {
  const graph = expansionTree();
  const expansion = buildExpansionGraph(graph);
  const initialIds = initialExpandedIds(expansion);
  const initialVisible = selectVisibleGraph(graph, expansion, initialIds);
  const initialLayout = buildGraphLayout(initialVisible);

  const previousPositions = new Map(
    initialLayout.nodes.map(item => [item.id, item.position])
  );

  const expandedIds = toggleNodeExpansion(expansion, initialIds, 'issue:A').expandedIds;
  const expandedVisible = selectVisibleGraph(graph, expansion, expandedIds);

  const nextLayout = buildIncrementalLayout(expandedVisible, {
    previousPositions,
    expansion,
    parentId: 'issue:A'
  });

  // Existing nodes (and unrelated branches) keep their exact positions.
  for (const nodeId of ['issue:ROOT', 'issue:A', 'issue:B', 'issue:C']) {
    const before = initialLayout.nodes.find(item => item.id === nodeId);
    const after = nextLayout.nodes.find(item => item.id === nodeId);
    expect(after.position).toEqual(before.position);
  }

  // Only the direct children are added; A1a stays out of the rendered layout.
  expect(nextLayout.nodes.map(item => item.id).sort()).toEqual(
    ['issue:A', 'issue:A1', 'issue:A2', 'issue:B', 'issue:C', 'issue:ROOT'].sort()
  );
  expect(nextLayout.nodes.some(item => item.id === 'issue:A1a')).toBe(false);
  expect(nextLayout.edges.some(item => item.target === 'issue:A1a')).toBe(false);

  expectNoOverlap(nextLayout.nodes);

  // New children are close to their parent rather than in a distant reset.
  const parent = nextLayout.nodes.find(item => item.id === 'issue:A').position;
  for (const childId of ['issue:A1', 'issue:A2']) {
    const child = nextLayout.nodes.find(item => item.id === childId).position;
    expect(Math.abs(child.x - parent.x)).toBeLessThan(1500);
    expect(Math.abs(child.y - parent.y)).toBeLessThan(1500);
  }

  // Connection handles still match the edges after the local update.
  for (const item of nextLayout.edges) {
    const source = nextLayout.nodes.find(candidate => candidate.id === item.source);
    const target = nextLayout.nodes.find(candidate => candidate.id === item.target);
    expect(source.data.handles.map(handle => handle.id)).toContain(item.sourceHandle);
    expect(target.data.handles.map(handle => handle.id)).toContain(item.targetHandle);
  }
});


test('Expanded children grow outward from their parent and align as a tidy stack', () => {
  const graph = expansionTree();
  const expansion = buildExpansionGraph(graph);
  const initialIds = initialExpandedIds(expansion);
  const initialLayout = buildGraphLayout(
    selectVisibleGraph(graph, expansion, initialIds)
  );
  const previousPositions = new Map(
    initialLayout.nodes.map(item => [item.id, item.position])
  );
  const expandedIds = toggleNodeExpansion(expansion, initialIds, 'issue:A').expandedIds;
  const expandedVisible = selectVisibleGraph(graph, expansion, expandedIds);
  const nextLayout = buildIncrementalLayout(expandedVisible, {
    previousPositions,
    expansion,
    parentId: 'issue:A'
  });

  const parent = nextLayout.nodes.find(item => item.id === 'issue:A').position;
  const childOne = nextLayout.nodes.find(item => item.id === 'issue:A1').position;
  const childTwo = nextLayout.nodes.find(item => item.id === 'issue:A2').position;

  expect(childOne.x).toBeGreaterThan(parent.x);
  expect(childTwo.x).toBeGreaterThan(parent.x);
  expect(childOne.x).toBe(childTwo.x);
  expect(Math.abs(childOne.y - parent.y)).toBeLessThanOrEqual(240);
  expect(Math.abs(childTwo.y - parent.y)).toBeLessThanOrEqual(240);
});


test('Incremental collapse keeps remaining positions and removes hidden edges', () => {
  const graph = expansionTree();
  const expansion = buildExpansionGraph(graph);
  let expandedIds = initialExpandedIds(expansion);
  expandedIds = toggleNodeExpansion(expansion, expandedIds, 'issue:A').expandedIds;
  expandedIds = toggleNodeExpansion(expansion, expandedIds, 'issue:A1').expandedIds;

  const fullVisible = selectVisibleGraph(graph, expansion, expandedIds);
  const fullLayout = buildGraphLayout(fullVisible);
  const positions = new Map(fullLayout.nodes.map(item => [item.id, item.position]));

  const collapsedIds = toggleNodeExpansion(expansion, expandedIds, 'issue:A').expandedIds;
  const collapsedVisible = selectVisibleGraph(graph, expansion, collapsedIds);

  const collapsedLayout = buildIncrementalLayout(collapsedVisible, {
    previousPositions: positions,
    expansion
  });

  for (const nodeId of ['issue:ROOT', 'issue:A', 'issue:B', 'issue:C']) {
    expect(collapsedLayout.nodes.find(item => item.id === nodeId).position)
      .toEqual(fullLayout.nodes.find(item => item.id === nodeId).position);
  }

  expect(collapsedLayout.nodes.some(item => item.id === 'issue:A1')).toBe(false);
  expect(collapsedLayout.nodes.some(item => item.id === 'issue:A1a')).toBe(false);
  expect(collapsedLayout.edges.some(item => item.source === 'issue:A')).toBe(false);
  expect(collapsedLayout.edges.some(item => item.target === 'issue:A1a')).toBe(false);
  expectNoOverlap(collapsedLayout.nodes);
});


test('Placement around a parent avoids collisions for many children', () => {
  const positions = [{ x: 0, y: 0 }];
  const parent = { x: 0, y: 0 };

  for (let index = 0; index < 18; index += 1) {
    const next = findFreePositionNearParent(parent, positions, parent);
    positions.push(next);
  }

  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const overlaps =
        Math.abs(positions[i].x - positions[j].x) < 248 &&
        Math.abs(positions[i].y - positions[j].y) < 178;
      expect(overlaps).toBe(false);
    }
  }
});


// A busy graph used by the "no overlap / no merge" tests below.
function busyGraph() {
  const issues = Array.from({ length: 9 }, (_, i) => node(`issue:B-${i}`));
  const related = Array.from({ length: 7 }, (_, i) => node(`issue:R-${i}`));
  const people = Array.from({ length: 6 }, (_, i) => node(`person:${i}`, 'PERSON'));

  return {
    rootId: 'issue:ROOT',
    nodes: [node('issue:ROOT'), ...issues, ...related, ...people],
    edges: [
      ...issues.map(item => edge('issue:ROOT', item.id, 'ISSUE_LINK', 'is blocked by')),
      // Two different relationships between the same pair: must not merge.
      edge('issue:ROOT', 'issue:R-0', 'ISSUE_LINK', 'relates to'),
      edge('issue:ROOT', 'issue:R-0', 'ISSUE_LINK', 'clones'),
      ...related.slice(1).map(item => edge('issue:ROOT', item.id, 'ISSUE_LINK', 'relates to')),
      ...people.map(person => edge('issue:ROOT', person.id, 'ASSIGNED_TO')),
      edge('person:0', 'person:1', 'MEMBER_OF')
    ]
  };
}


test('Cards never overlap', () => {
  const { nodes } = buildGraphLayout(busyGraph());

  // Card footprint incl. impact badge and ring (see graph.css).
  const WIDTH = 240 + 8;
  const HEIGHT = 170 + 8;

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i].position;
      const b = nodes[j].position;

      const overlap =
        Math.abs(a.x - b.x) < WIDTH &&
        Math.abs(a.y - b.y) < HEIGHT;

      expect(overlap).toBe(false);
    }
  }
});


test('Draws every relationship as its own edge with its own endpoints and lane', () => {
  const graph = busyGraph();
  const { nodes, edges } = buildGraphLayout(graph);

  // No merging: one edge per backend relationship.
  expect(edges).toHaveLength(graph.edges.length);
  expect(new Set(edges.map(item => item.id)).size).toBe(edges.length);

  // Each edge end has its own connection point on the card.
  const endpoints = edges.flatMap(item => [
    `${item.source}|${item.sourceHandle}`,
    `${item.target}|${item.targetHandle}`
  ]);
  expect(new Set(endpoints).size).toBe(endpoints.length);

  // Every referenced handle exists on its node.
  const handlesOf = id => nodes.find(item => item.id === id).data.handles.map(h => h.id);
  for (const item of edges) {
    expect(handlesOf(item.source)).toContain(item.sourceHandle);
    expect(handlesOf(item.target)).toContain(item.targetHandle);
  }

  // The 9 blocker edges share one corridor, so each needs its own lane.
  const blockerLanes = edges
    .filter(item => item.data.category === 'blocking')
    .map(item => item.data.laneOffset);
  expect(new Set(blockerLanes).size).toBe(blockerLanes.length);
});


test('Edges from a wrapped column pass between the inner column cards', () => {
  const { nodes } = buildGraphLayout(busyGraph());

  const blockers = nodes.filter(item => item.data.role === 'blocker');
  const innerX = Math.max(...blockers.map(item => item.position.x));

  const inner = blockers.filter(item => item.position.x === innerX);
  const outer = blockers.filter(item => item.position.x < innerX);

  expect(outer.length).toBeGreaterThan(0);

  // An outer card's edge to the root leaves from the middle of its right
  // side and runs horizontally; it must not cross any inner card.
  for (const card of outer) {
    const edgeY = card.position.y + 170 / 2;

    for (const blocker of inner) {
      const crosses =
        edgeY > blocker.position.y - 4 &&
        edgeY < blocker.position.y + 170 + 4;

      expect(crosses).toBe(false);
    }
  }
});
