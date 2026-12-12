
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
import LaneEdge from './LaneEdge';
import GraphInspector from './GraphInspector';
import {
  buildGraphLayout,
  RELATIONSHIP_STYLES
} from './graphLayout';
import {
  FILTERS,
  matchesFilter,
  countByFilter,
  emptyStateFor
} from './graphFilters';

import './graph.css';

const nodeTypes = {
  entity: EntityNode
};

const edgeTypes = {
  lane: LaneEdge
};

// Theme preference is remembered in the app iframe's localStorage.
const THEME_STORAGE_KEY = 'changelens.graphTheme';

function readStoredTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'light'
      ? 'light'
      : 'dark';
  } catch (error) {
    // Storage can be blocked; dark is the default.
    return 'dark';
  }
}

// Canvas colours that are set through props rather than CSS.
const THEME_CANVAS = {
  light: { dots: '#C8D0DB', labelBg: '#FFFFFF' },
  dark: { dots: '#2C333A', labelBg: '#22272B' }
};

const NODE_COLORS = {
  root: '#0C66E4',
  blocker: '#AE2E24',
  related: '#5E4DB2',
  ownership: '#44546F',
  additional: '#206A83'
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
  // With an overlay, the view is focused on the overlay entities by
  // default; the user can switch to the full context (others dimmed).
  const [showAllContext, setShowAllContext] = useState(false);

  // Dark theme by default (easier on the eyes on a large canvas).
  const [theme, setTheme] = useState(readStoredTheme);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';

    setTheme(next);

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (error) {
      // Not persisted; the toggle still works for this session.
    }
  }

  const canvasColors = THEME_CANVAS[theme];

  const focused = Boolean(overlay) && !showAllContext;

  // The graph actually laid out: either the full M0 graph, or only the
  // highlighted entities and relationships (plus the root change).
  const visibleGraph = useMemo(() => {
    if (!focused) return graph;

    const nodeIds = new Set(overlay.highlightedNodeIds || []);
    const edgeIds = new Set(overlay.highlightedEdgeIds || []);

    nodeIds.add(graph.rootId);

    return {
      ...graph,
      nodes: graph.nodes.filter(node => nodeIds.has(node.id)),
      edges: graph.edges.filter(edge =>
        edgeIds.has(edge.id) &&
        nodeIds.has(edge.source) &&
        nodeIds.has(edge.target)
      )
    };
  }, [graph, overlay, focused]);

  const layout = useMemo(
    () => buildGraphLayout(visibleGraph),
    [visibleGraph]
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
        .filter(node => matchesFilter(node.data.role, filter))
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
      Boolean(connectedIds) && !connectedIds.has(node.id);

    // Dimming is applied through a CSS class (see .cl-node--dimmed)
    // rather than node opacity: an opaque card keeps hiding the edges
    // and labels behind it, while only its content fades.
    return {
      ...node,
      hidden: !visibleIds.has(node.id),
      data: {
        ...node.data,
        impact: overlayIndex
          ? overlayIndex.annotations.get(node.id) || null
          : null,
        dimmed: dimmedBySelection || !inOverlay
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

    // Edge "style" only reaches the line, so faded edges also fade their
    // label explicitly. Labels of relationships outside the overlay are
    // removed entirely to keep the analytical view readable.
    const faded = !highlighted || !inOverlay;

    // Category colour for the active theme (line, arrow and label).
    const appearance = RELATIONSHIP_STYLES[edge.data?.category];
    const color = appearance
      ? (theme === 'dark' ? appearance.darkColor : appearance.color)
      : edge.style?.stroke;

    const labelStyle = { ...edge.labelStyle, fill: color };
    const labelBgStyle = {
      ...edge.labelBgStyle,
      fill: canvasColors.labelBg,
      stroke: color
    };

    return {
      ...edge,
      markerEnd: edge.markerEnd
        ? { ...edge.markerEnd, color }
        : undefined,
      hidden: !visible,
      label: inOverlay ? edge.label : undefined,
      labelStyle: faded
        ? { ...labelStyle, opacity: 0.3 }
        : labelStyle,
      labelBgStyle: faded
        ? { ...labelBgStyle, fillOpacity: 0.6, strokeOpacity: 0.1 }
        : labelBgStyle,
      style: {
        ...edge.style,
        stroke: color,
        strokeWidth:
          overlayIndex && inOverlay
            ? baseWidth + 1.5
            : baseWidth,
        opacity: !highlighted
          ? 0.2
          : inOverlay
            ? 1
            : 0.3
      }
    };
  });

  const filterCounts = useMemo(
    () => countByFilter(nodes),
    [nodes]
  );

  const blockerCount = filterCounts.blocker;

  const relatedCount = filterCounts.related;

  // Shown over the canvas when the active filter matches only the root.
  const rootLabel =
    graph.nodes.find(node => node.id === graph.rootId)?.label ||
    'this change';

  const emptyState = emptyStateFor(
    filter,
    filterCounts[filter],
    rootLabel
  );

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
    <section className={`cl-graph cl-graph--${theme}`}>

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

        <div className="cl-graph-header-actions">
          {overlay && (
            <button
              type="button"
              className="cl-button"
              aria-pressed={showAllContext}
              onClick={() => {
                setSelection(null);
                setShowAllContext(value => !value);
              }}
            >
              {showAllContext
                ? 'Show affected only'
                : 'Show full context'}
            </button>
          )}

          <button
            type="button"
            className="cl-button"
            aria-pressed={theme === 'dark'}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>

          <button
            className="cl-button"
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? 'Collapse' : 'Expand canvas'}
          </button>
        </div>
      </header>

      <div className="cl-graph-stats">
        <div className="cl-stat">
          <span>Entities</span>
          <strong>{visibleGraph.nodes.length}</strong>
        </div>

        <div className="cl-stat">
          <span>Relationships</span>
          <strong>{visibleGraph.edges.length}</strong>
        </div>

        <div className={blockerCount > 0 ? 'cl-stat cl-stat--danger' : 'cl-stat'}>
          <span>Blocking work items</span>
          <strong>{blockerCount}</strong>
        </div>

        <div className="cl-stat">
          <span>Related resources</span>
          <strong>{relatedCount}</strong>
        </div>
      </div>

      <div className="cl-filter-bar">
        {FILTERS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={
              filter === id
                ? 'cl-filter cl-filter--active'
                : 'cl-filter'
            }
            aria-pressed={filter === id}
            onClick={() => changeFilter(id)}
          >
            {label}
            <span className="cl-filter-count">
              {filterCounts[id]}
            </span>
          </button>
        ))}
      </div>

      {/* Empty filter message. Rendered above the canvas, not inside it,
          so it is visible without scrolling the issue panel. */}
      {emptyState && (
        <div className="cl-graph-filter-empty" role="status">
          <strong>{emptyState.title}</strong>
          <span>{emptyState.description}</span>
          {filter !== 'all' && (
            <button
              type="button"
              className="cl-button"
              onClick={() => changeFilter('all')}
            >
              Show all context
            </button>
          )}
        </div>
      )}

      <div
        ref={canvasRef}
        className="cl-flow-canvas"
        style={{ height: expanded ? 850 : 540 }}
      >
        <ReactFlow
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          colorMode={theme}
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
            color={canvasColors.dots}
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


      {/* Relationship legend, generated from the same style map used to
          draw the edges so colours always match. */}
      <div className="cl-relationship-legend">
        {Object.entries(RELATIONSHIP_STYLES).map(([category, appearance]) => (
          <div
            className="cl-relationship-item"
            key={category}
          >
            <span
              className="cl-relationship-line"
              style={{
                borderTopColor: theme === 'dark'
                  ? appearance.darkColor
                  : appearance.color,
                borderTopStyle: appearance.dashed ? 'dashed' : 'solid'
              }}
            />

            {appearance.label}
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
