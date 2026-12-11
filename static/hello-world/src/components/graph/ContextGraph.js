
import React, {
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';

import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  Panel,
  useNodesState,
  useEdgesState
} from '@xyflow/react';

import '@xyflow/react/dist/style.css';

import EntityNode from './EntityNode';
import GraphInspector from './GraphInspector';
import { buildGraphLayout } from './graphLayout';

import './graph.css';

const nodeTypes = {
  entity: EntityNode
};

const FILTERS = [
  ['all', 'All context'],
  ['blocker', 'Blockers'],
  ['related', 'Related work'],
  ['ownership', 'Ownership']
];

const NODE_COLORS = {
  root: '#0C66E4',
  blocker: '#C9372C',
  related: '#6554C0',
  ownership: '#626F86',
  additional: '#008DA6'
};

/**
 * Interactive context graph.
 *
 * @param {object} props
 * @param {object} props.graph   M0 context graph.
 * @param {object} [props.overlay] Optional module graph overlay
 *   ({ highlightedNodeIds, highlightedEdgeIds, annotations }). When set,
 *   highlighted entities and relationships are emphasised, everything
 *   else is dimmed, and nodes show their annotation (e.g. M1 impact).
 * @param {string} [props.eyebrow]
 * @param {string} [props.title]
 * @param {string} [props.description]
 * @param {string} [props.canvasLabel]
 */
export default function ContextGraph({
  graph,
  overlay = null,
  eyebrow = 'Connected engineering context',
  title = 'Change impact map',
  description = 'Explore relationships surrounding the current change.',
  canvasLabel = 'READ-ONLY CONTEXT MAP'
}) {
  const layout = useMemo(
    () => buildGraphLayout(graph),
    [graph]
  );

  // Lookup structures for the optional overlay. Overlay IDs reference
  // the backend (M0) node and edge identifiers.
  const overlayIndex = useMemo(() => {
    if (!overlay) return null;

    return {
      nodeIds: new Set(overlay.highlightedNodeIds || []),
      edgeIds: new Set(overlay.highlightedEdgeIds || []),
      annotations: new Map(
        (overlay.annotations || []).map(annotation => [
          annotation.nodeId,
          annotation
        ])
      )
    };
  }, [overlay]);

  const [nodes, setNodes, onNodesChange] =
    useNodesState(layout.nodes);

  const [edges, setEdges, onEdgesChange] =
    useEdgesState(layout.edges);

  const [filter, setFilter] = useState('all');
  const [selection, setSelection] = useState(null);
  const [instance, setInstance] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const canvasRef = useRef(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');

  // Listen for browser exits too, including Escape, so the button stays accurate.
  useEffect(() => {
    const updateFullscreen = () => {
      setFullscreen(document.fullscreenElement === canvasRef.current);
    };
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  async function toggleFullscreen() {
    setFullscreenError('');
    try {
      if (document.fullscreenElement === canvasRef.current) {
        await document.exitFullscreen();
      } else {
        // The request must run directly from the click to retain user activation.
        await canvasRef.current.requestFullscreen();
      }
    } catch (error) {
      // Jira controls the iframe permissions; show a useful message if denied.
      setFullscreenError('Fullscreen is unavailable here. Use Expand canvas to enlarge the map.');
    }
  }

  useEffect(() => {
    if (!instance || !canvasRef.current) return;
    let frame;
    // Wait for actual canvas dimensions rather than guessing when fullscreen settles.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        instance.fitView({ padding: 0.2, maxZoom: 1 });
      });
    });
    observer.observe(canvasRef.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [instance]);

  useEffect(() => {
    setNodes(layout.nodes);
    setEdges(layout.edges);
    setSelection(null);
  }, [layout, setNodes, setEdges]);

  const visibleIds = useMemo(() => {
    return new Set(
      nodes
        .filter(node =>
          filter === 'all' ||
          node.data.role === 'root' ||
          node.data.role === filter ||
          (
            filter === 'related' &&
            node.data.role === 'additional'
          )
        )
        .map(node => node.id)
    );
  }, [nodes, filter]);

  const connectedIds = useMemo(() => {
    if (selection?.kind !== 'node') return null;

    const id = selection.value.id;
    const connected = new Set([id]);

    edges.forEach(edge => {
      if (edge.source === id) connected.add(edge.target);
      if (edge.target === id) connected.add(edge.source);
    });

    return connected;
  }, [selection, edges]);

  const displayNodes = nodes.map(node => {
    // Without an overlay every node is "in" the view.
    const inOverlay =
      !overlayIndex || overlayIndex.nodeIds.has(node.id);

    const dimmedBySelection =
      connectedIds && !connectedIds.has(node.id);

    return {
      ...node,
      hidden: !visibleIds.has(node.id),
      data: overlayIndex
        ? {
            ...node.data,
            impact: overlayIndex.annotations.get(node.id) || null
          }
        : node.data,
      style: {
        ...node.style,
        opacity: dimmedBySelection
          ? 0.2
          : inOverlay
            ? 1
            : 0.25
      }
    };
  });

  const displayEdges = edges.map(edge => {
    const visible =
      visibleIds.has(edge.source) &&
      visibleIds.has(edge.target);

    const highlighted =
      !connectedIds ||
      (
        connectedIds.has(edge.source) &&
        connectedIds.has(edge.target)
      );

    // A consolidated layout edge is part of the overlay when any of the
    // backend relationships it represents is highlighted.
    const inOverlay =
      !overlayIndex ||
      (edge.data?.relationships || []).some(relationship =>
        overlayIndex.edgeIds.has(relationship.id)
      );

    const baseWidth = edge.style?.strokeWidth || 1.5;

    return {
      ...edge,
      hidden: !visible,
      style: {
        ...edge.style,
        strokeWidth:
          overlayIndex && inOverlay
            ? baseWidth + 1.5
            : baseWidth,
        opacity: !highlighted
          ? 0.12
          : inOverlay
            ? 1
            : 0.1
      }
    };
  });

console.log('Graph backend edges:', graph.edges);
console.log('React Flow edges:', displayEdges);
console.log('React Flow nodes:', displayNodes);

  const blockerCount = nodes.filter(
    node => node.data.role === 'blocker'
  ).length;

  const relatedCount = nodes.filter(
    node => node.data.role === 'related'
  ).length;

  function changeFilter(value) {
    setFilter(value);
    setSelection(null);
  }

  useEffect(() => {
    if (!instance) return;

    const frame = requestAnimationFrame(() => {
      instance.fitView({
        padding: 0.2,
        duration: 300,
        maxZoom: 1
      });
    });

    return () => cancelAnimationFrame(frame);
  }, [instance, filter, expanded, layout]);

  return (
    <section className="cl-graph">

      <header className="cl-graph-header">
        <div>
          <span className="cl-eyebrow">
            {eyebrow}
          </span>

          <h2>{title}</h2>

          <p>
            {description}
          </p>
        </div>

        <button
          className="cl-button"
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? 'Collapse' : 'Expand canvas'}
        </button>
      </header>

      <div className="cl-graph-stats">
        <div className="cl-stat">
          <span>Entities</span>
          <strong>{graph.nodes.length}</strong>
        </div>

        <div className="cl-stat">
          <span>Relationships</span>
          <strong>{graph.edges.length}</strong>
        </div>

        <div className="cl-stat cl-stat--danger">
          <span>Blocking work items</span>
          <strong>{blockerCount}</strong>
        </div>

        <div className="cl-stat">
          <span>Related resources</span>
          <strong>{relatedCount}</strong>
        </div>
      </div>

      <div className="cl-filter-bar">
        {FILTERS.map(([value, label]) => (
          <button
            key={value}
            className={
              filter === value
                ? 'cl-filter cl-filter--active'
                : 'cl-filter'
            }
            onClick={() => changeFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        ref={canvasRef}
        className="cl-flow-canvas"
        style={{ height: expanded ? 850 : 540 }}
      >
        <ReactFlow
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onInit={setInstance}
          onNodeClick={(_, node) => {
            setSelection({
              kind: 'node',
              value: node.data
            });
          }}
          onEdgeClick={(_, edge) => {
            setSelection({
              kind: 'edge',
              value: edge
            });
          }}
          onPaneClick={() => setSelection(null)}
          onError={(code, message) => {
            console.error('React Flow error:', code, message);
          }}
          nodesConnectable={false}
          edgesReconnectable={false}
          deleteKeyCode={null}
          minZoom={0.15}
          maxZoom={2}
          fitView
          fitViewOptions={{
            padding: 0.2,
            maxZoom: 1
          }}
        >
            
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={1}
            color="#C8D0DB"
          />

          <Controls showInteractive={false} />



          <Panel position="top-left">
            <div className="cl-canvas-label">
              {canvasLabel}
            </div>
          </Panel>

          <Panel position="top-right">
            <button
              type="button"
              className="cl-button"
              onClick={toggleFullscreen}
              aria-pressed={fullscreen}
            >
              {fullscreen ? 'Exit fullscreen' : 'Full screen'}
            </button>
            <button
              className="cl-button"
              onClick={() => instance?.fitView({
                padding: 0.2,
                duration: 300,
                maxZoom: 1
              })}
            >
              Fit view
            </button>
            {fullscreenError && <p role="alert">{fullscreenError}</p>}
          </Panel>
        </ReactFlow>
      </div>

      <div className="cl-graph-legend">
        {Object.entries(NODE_COLORS).map(([role, color]) => (
          <div key={role}>
            <span style={{ backgroundColor: color }} />

            {({
              root: 'Current change',
              blocker: 'Blocking dependency',
              related: 'Related context',
              ownership: 'Ownership',
              additional: 'Additional context'
            })[role]}
          </div>
        ))}
      </div>


<div className="cl-relationship-legend">
  {[
    ['blocking', 'Blocking dependency'],
    ['related', 'Related work'],
    ['ownership', 'Ownership / project'],
    ['structural', 'Structural relationship']
  ].map(([type, label]) => (
    <div
      className="cl-relationship-item"
      key={type}
    >
      <span
        className={
          `cl-relationship-line
           cl-relationship-line--${type}`
        }
      />

      {label}
    </div>
  ))}
</div>


      <GraphInspector
        selection={selection}
        graph={graph}
        onClose={() => setSelection(null)}
      />

      <footer className="cl-graph-footer">
        Select an entity or relationship to inspect its evidence.
        Drag to reposition nodes and scroll to zoom.
      </footer>

    </section>
  );
}
