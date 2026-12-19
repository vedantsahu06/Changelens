// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import ContextGraph from './ContextGraph';
import EntityNode from './EntityNode';


const mockFitView = jest.fn();
const mockInstance = { fitView: mockFitView };
let mockLastProps = null;

jest.mock('@xyflow/react', () => {
  const ReactLib = require('react');

  return {
    MarkerType: { ArrowClosed: 'arrowclosed' },
    Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
    BackgroundVariant: { Dots: 'dots' },

    ReactFlow: props => {
      mockLastProps = props;

      ReactLib.useEffect(() => {
        props.onInit?.(mockInstance);
      }, []);

      return ReactLib.createElement(
        'div',
        { 'data-testid': 'react-flow' },
        props.nodes.map(node => ReactLib.createElement(
          'div',
          { key: node.id, 'data-node-id': node.id },
          ReactLib.createElement(
            'button',
            {
              type: 'button',
              'data-testid': `select-${node.id}`,
              onClick: () => props.onNodeClick?.({}, node)
            },
            node.data.label || node.id
          ),
          node.data.hasChildren
            ? ReactLib.createElement(
                'button',
                {
                  type: 'button',
                  'data-testid': `toggle-${node.id}`,
                  'aria-label': `${node.data.expanded ? 'Collapse' : 'Expand'} ${node.data.label || node.id}`,
                  'aria-expanded': Boolean(node.data.expanded),
                  onClick: event => {
                    event.stopPropagation();
                    node.data.onToggleExpand?.(node.id);
                  }
                },
                node.data.expanded ? '−' : '+'
              )
            : null
        )),
        props.edges.map(edge =>
          ReactLib.createElement(
            'button',
            {
              key: edge.id,
              type: 'button',
              'data-testid': `edge-${edge.id}`,
              'data-edge-label': edge.label || '',
              onClick: () => props.onEdgeClick?.({}, edge),
              onMouseEnter: () => props.onEdgeMouseEnter?.({}, edge),
              onMouseLeave: () => props.onEdgeMouseLeave?.({}, edge)
            },
            edge.id
          )
        ),
        props.children
      );
    },

    Background: () => null,
    Controls: () => null,
    Panel: ({ children }) => ReactLib.createElement('div', null, children),
    Handle: () => null,
    BaseEdge: () => null,
    getSmoothStepPath: () => ['M 0 0', 0, 0],
    useUpdateNodeInternals: () => () => {},
    useNodesState: initial => ReactLib.useState(initial),
    useEdgesState: initial => ReactLib.useState(initial)
  };
});


globalThis.IS_REACT_ACT_ENVIRONMENT = true;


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
  type: 'ISSUE_LINK',
  label: 'Relates to',
  evidence: [{ source: 'jira', reference: null }],
  ...extra
});


function treeGraph() {
  return {
    rootId: 'R',
    nodes: [
      node('R'),
      node('A'),
      node('B'),
      node('C'),
      node('A1'),
      node('A2'),
      node('A1a'),
      node('B1')
    ],
    edges: [
      edge('R', 'A', { id: 'e-ra' }),
      edge('R', 'B', { id: 'e-rb' }),
      edge('R', 'C', { id: 'e-rc' }),
      edge('A', 'A1', { id: 'e-a-a1' }),
      edge('A', 'A2', { id: 'e-a-a2' }),
      edge('A1', 'A1a', { id: 'e-a1-a1a' }),
      edge('B', 'B1', { id: 'e-b-b1' })
    ]
  };
}


function largeGraph() {
  const nodes = [node('R')];
  const edges = [];

  for (let branch = 0; branch < 6; branch += 1) {
    let parent = 'R';
    for (let level = 1; level <= 12; level += 1) {
      const id = `B${branch}-L${level}`;
      nodes.push(node(id));
      edges.push(edge(parent, id, { id: `edge-${id}` }));
      parent = id;
    }
  }

  return { rootId: 'R', nodes, edges };
}


let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mockFitView.mockClear();
  mockLastProps = null;

  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  global.requestAnimationFrame = callback => {
    callback(0);
    return 1;
  };
  global.cancelAnimationFrame = () => {};
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(element) {
  await act(async () => { root.render(element); });
  await act(async () => {});
}

function nodeIds() {
  return mockLastProps.nodes.map(item => item.id).sort();
}

function edgeIds() {
  return mockLastProps.edges.map(item => item.id).sort();
}

function positionOf(id) {
  return mockLastProps.nodes.find(item => item.id === id).position;
}

async function click(testId) {
  const element = container.querySelector(`[data-testid="${testId}"]`);
  expect(element).not.toBeNull();
  await act(async () => { element.click(); });
  await act(async () => {});
}


test('Initial graph renders only Level 0 and Level 1 nodes and edges', async () => {
  await render(<ContextGraph graph={treeGraph()} />);

  expect(nodeIds()).toEqual(['A', 'B', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-ra', 'e-rb', 'e-rc']);

  // Level 0 and Level 1 only; deeper nodes and their edges are not passed
  // to React Flow at all.
  for (const hidden of ['A1', 'A2', 'A1a', 'B1']) {
    expect(mockLastProps.nodes.some(item => item.id === hidden)).toBe(false);
    expect(container.querySelector(`[data-testid="select-${hidden}"]`)).toBeNull();
  }

  const rootNode = mockLastProps.nodes.find(item => item.id === 'R');
  const aNode = mockLastProps.nodes.find(item => item.id === 'A');
  const cNode = mockLastProps.nodes.find(item => item.id === 'C');

  expect(rootNode.data.expanded).toBe(true);
  expect(rootNode.data.hasChildren).toBe(true);
  expect(aNode.data.expanded).toBe(false);
  expect(aNode.data.hasChildren).toBe(true);
  expect(cNode.data.hasChildren).toBe(false);
  expect(container.querySelector('[data-testid="toggle-C"]')).toBeNull();
  expect(container.querySelector('[data-testid="toggle-A"]')).not.toBeNull();

  // Labels are quiet by default; level context and visible/total counts
  // explain the graph compactly without hiding data.
  expect(mockLastProps.edges.every(edge => edge.label === undefined)).toBe(true);
  expect(container.textContent).toContain('Showing levels 0-1 of 3');
  expect(container.textContent).toContain('Entities shown');
  expect(container.textContent).toContain('Relationships shown');
});


test('Edge labels reveal on hover, selection or toggle, and branches can be reset', async () => {
  await render(<ContextGraph graph={treeGraph()} />);

  const edgeRa = () => mockLastProps.edges.find(edge => edge.id === 'e-ra');

  // Hover reveals only that edge label.
  await act(async () => {
    mockLastProps.onEdgeMouseEnter({}, edgeRa());
  });
  expect(edgeRa().label).toBe('Relates to');
  expect(mockLastProps.edges.find(edge => edge.id === 'e-rb').label).toBeUndefined();

  await act(async () => {
    mockLastProps.onEdgeMouseLeave({}, edgeRa());
  });
  expect(edgeRa().label).toBeUndefined();

  // Selecting a node reveals labels on its incident relationships.
  await click('select-A');
  expect(edgeRa().label).toBe('Relates to');
  expect(mockLastProps.edges.find(edge => edge.id === 'e-rb').label).toBeUndefined();

  // Clicking an edge selects it and reveals its label.
  await click('select-B');
  await click('edge-e-rb');
  expect(mockLastProps.edges.find(edge => edge.id === 'e-rb').label).toBe('Relates to');
  expect(container.textContent).toContain('Relationship inspector');

  // Explicit toggle reveals all labels for users who want them.
  function buttonByText(text) {
    return [...container.querySelectorAll('header button')]
      .find(button => button.textContent.trim() === text);
  }

  await act(async () => { buttonByText('Show edge labels').click(); });
  await act(async () => {});
  expect(mockLastProps.edges.every(edge => edge.label === 'Relates to')).toBe(true);

  await act(async () => { buttonByText('Hide edge labels').click(); });
  await act(async () => {});
  // The selected edge keeps its label for context; the rest are quiet again.
  expect(mockLastProps.edges.find(edge => edge.id === 'e-rb').label).toBe('Relates to');
  expect(mockLastProps.edges.find(edge => edge.id === 'e-ra').label).toBeUndefined();
  expect(mockLastProps.edges.find(edge => edge.id === 'e-rc').label).toBeUndefined();

  // Expand several branches, then reset to the initial Levels 0 + 1 view.
  await click('toggle-A');
  await click('toggle-A1');
  const positionA = positionOf('A');
  const reset = buttonByText('Reset branches');
  expect(reset.disabled).toBe(false);

  await act(async () => { reset.click(); });
  await act(async () => {});

  expect(nodeIds()).toEqual(['A', 'B', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-ra', 'e-rb', 'e-rc']);
  expect(positionOf('A')).toEqual(positionA);
  expect(buttonByText('Reset branches').disabled).toBe(true);
});


test('Expansion works recursively, stays independent, and preserves node positions', async () => {
  await render(<ContextGraph graph={treeGraph()} />);

  const before = {
    R: positionOf('R'),
    A: positionOf('A'),
    B: positionOf('B'),
    C: positionOf('C')
  };

  mockFitView.mockClear();

  await click('toggle-A');
  expect(nodeIds()).toEqual(['A', 'A1', 'A2', 'B', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-a-a1', 'e-a-a2', 'e-ra', 'e-rb', 'e-rc']);
  expect(nodeIds().includes('A1a')).toBe(false);

  // Existing positions are preserved and the viewport is not refitted.
  expect(positionOf('R')).toEqual(before.R);
  expect(positionOf('A')).toEqual(before.A);
  expect(positionOf('B')).toEqual(before.B);
  expect(positionOf('C')).toEqual(before.C);
  expect(mockFitView).not.toHaveBeenCalled();

  // Expand Level 2 A1 -> Level 3 A1a.
  await click('toggle-A1');
  expect(nodeIds()).toEqual(['A', 'A1', 'A1a', 'A2', 'B', 'C', 'R']);

  // Expanding B later leaves A's branch unchanged.
  const a1aPosition = positionOf('A1a');
  await click('toggle-B');
  expect(nodeIds()).toEqual(['A', 'A1', 'A1a', 'A2', 'B', 'B1', 'C', 'R']);
  expect(positionOf('A1a')).toEqual(a1aPosition);
  expect(mockFitView).not.toHaveBeenCalled();
  expect(mockLastProps.nodes.find(item => item.id === 'A').data.expanded).toBe(true);

  // Collapse A hides A's descendants only, keeps B/B1, and re-expanding
  // A shows its direct children without restoring A1's old expansion.
  await click('toggle-A');
  expect(nodeIds()).toEqual(['A', 'B', 'B1', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-b-b1', 'e-ra', 'e-rb', 'e-rc']);

  await click('toggle-A');
  expect(nodeIds()).toEqual(['A', 'A1', 'A2', 'B', 'B1', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-a-a1', 'e-a-a2', 'e-b-b1', 'e-ra', 'e-rb', 'e-rc']);
  expect(mockLastProps.nodes.find(item => item.id === 'A1').data.expanded).toBe(false);
});


test('Node selection/detail inspection survives expansion and collapse', async () => {
  await render(<ContextGraph graph={treeGraph()} />);

  await click('select-A');
  expect(container.textContent).toContain('Entity inspector');
  expect(container.textContent).toContain('Summary A');

  // Expansion is a separate action; it must not clear the selected node's
  // inspector or select something else.
  await click('toggle-A');
  expect(container.textContent).toContain('Entity inspector');
  expect(container.textContent).toContain('Summary A');

  // Edge inspection remains available.
  await click('edge-e-a-a1');
  expect(container.textContent).toContain('Relationship inspector');
});


test('Root collapse and re-expand keeps the root and resets deeper branches', async () => {
  await render(<ContextGraph graph={treeGraph()} />);

  await click('toggle-A');
  await click('toggle-A1');
  await click('toggle-R');

  expect(nodeIds()).toEqual(['R']);
  expect(edgeIds()).toEqual([]);

  await click('toggle-R');
  expect(nodeIds()).toEqual(['A', 'B', 'C', 'R']);
  expect(edgeIds()).toEqual(['e-ra', 'e-rb', 'e-rc']);
});


test('Large graphs do not pass hidden descendants to React Flow', async () => {
  await render(<ContextGraph graph={largeGraph()} />);

  expect(mockLastProps.nodes).toHaveLength(7);
  expect(mockLastProps.edges).toHaveLength(6);
  expect(mockLastProps.nodes.some(item => item.id.includes('L2'))).toBe(false);

  await click('toggle-B0-L1');
  expect(mockLastProps.nodes).toHaveLength(8);
  expect(mockLastProps.nodes.some(item => item.id === 'B0-L2')).toBe(true);
  expect(mockLastProps.nodes.some(item => item.id === 'B0-L3')).toBe(false);
});


test('Focused overlay keeps ancestors reachable while starting at Level 0 + 1', async () => {
  const graph = {
    rootId: 'R',
    nodes: [node('R'), node('A'), node('B'), node('C')],
    edges: [
      edge('R', 'A', { id: 'e-ra' }),
      edge('R', 'C', { id: 'e-rc' }),
      edge('A', 'B', { id: 'e-ab' })
    ]
  };

  const overlay = {
    highlightedNodeIds: ['B'],
    highlightedEdgeIds: ['e-ab'],
    annotations: [{ nodeId: 'B', label: 'Highlighted', severity: 'high' }]
  };

  await render(<ContextGraph graph={graph} overlay={overlay} />);

  // B is deeper than Level 1, so its Level 1 ancestor A is shown first.
  expect(nodeIds()).toEqual(['A', 'R']);

  await click('toggle-A');
  expect(nodeIds()).toEqual(['A', 'B', 'R']);
  expect(edgeIds()).toEqual(['e-ab', 'e-ra']);
});


test('EntityNode expansion control is separate from node selection and uses plus/minus', async () => {
  const onToggleExpand = jest.fn();
  const onParentClick = jest.fn();

  const data = {
    role: 'related',
    type: 'ISSUE',
    label: 'A',
    data: { summary: 'Summary A' },
    handles: [],
    level: 1,
    hasChildren: true,
    expanded: false,
    onToggleExpand
  };

  await render(
    <div onClick={onParentClick}>
      <EntityNode id="A" data={data} selected={false} />
    </div>
  );

  const level = container.querySelector('.cl-node-level');
  expect(level).not.toBeNull();
  expect(level.textContent).toBe('L1');

  const button = container.querySelector('.cl-node-expand');
  expect(button).not.toBeNull();
  expect(button.getAttribute('type')).toBe('button');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.getAttribute('aria-label')).toBe('Expand A');
  expect(button.textContent).toBe('+');

  await act(async () => { button.click(); });

  expect(onToggleExpand).toHaveBeenCalledWith('A');
  expect(onParentClick).not.toHaveBeenCalled();

  await render(
    <div onClick={onParentClick}>
      <EntityNode id="A" data={{ ...data, expanded: true }} selected={false} />
    </div>
  );

  const expandedButton = container.querySelector('.cl-node-expand');
  expect(expandedButton.getAttribute('aria-expanded')).toBe('true');
  expect(expandedButton.getAttribute('aria-label')).toBe('Collapse A');
  expect(expandedButton.textContent).toBe('−');

  // Leaves never receive an expansion control.
  await render(
    <div onClick={onParentClick}>
      <EntityNode id="C" data={{ ...data, label: 'C', hasChildren: false }} selected={false} />
    </div>
  );
  expect(container.querySelector('.cl-node-expand')).toBeNull();
});
