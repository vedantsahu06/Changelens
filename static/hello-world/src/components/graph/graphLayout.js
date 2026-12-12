
import { MarkerType } from '@xyflow/react';

const NODE_WIDTH = 240;
// Vertical distance between card rows. Cards (incl. the impact badge) are
// at most ~CARD_HEIGHT tall, so ROW_HEIGHT leaves a clear gap between them.
const CARD_HEIGHT = 170;
const ROW_HEIGHT = 240;
const COLUMN_GAP = 480;

// Edge lanes: parallel edges in one corridor are spaced LANE_SPACING px
// apart, compressed if needed to fit within MAX_LANE_SPREAD.
const LANE_SPACING = 18;
const MAX_LANE_SPREAD = 160;

// Spacing between wrapped columns / cards inside one group.
const COLUMN_STEP = NODE_WIDTH + 80;

// Large groups wrap into additional columns / rows so the graph keeps a
// readable aspect ratio and "fit view" does not zoom out to illegibility.
const MAX_PER_COLUMN = 5;
const OWNERSHIP_PER_ROW = 4;

// One dedicated, dark colour per relationship category. Exported so the
// legend always matches what is drawn.
export const RELATIONSHIP_STYLES = {
  blocking: {
    label: 'Blocking dependency',
    color: '#AE2E24',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#FD9891',
    width: 2.2,
    dashed: false
  },
  related: {
    label: 'Related work',
    color: '#5E4DB2',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#B8ACF6',
    width: 1.8,
    dashed: true
  },
  operational: {
    label: 'Incident / service',
    color: '#A54800',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#FEC195',
    width: 1.8,
    dashed: false
  },
  development: {
    label: 'Code (pull request / repository)',
    color: '#216E4E',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#7EE2B8',
    width: 1.8,
    dashed: false
  },
  documentation: {
    label: 'Documentation',
    color: '#206A83',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#9DD9EE',
    width: 1.8,
    dashed: true
  },
  historical: {
    label: 'Historical match',
    color: '#943D73',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#F797D2',
    width: 1.6,
    dashed: true
  },
  ownership: {
    label: 'Ownership / project',
    color: '#44546F',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#B6C2CF',
    width: 1.6,
    dashed: false
  },
  structural: {
    label: 'Structure (parent, component, release)',
    color: '#0055CC',
    // Lighter variant with enough contrast on the dark canvas.
    darkColor: '#85B8FF',
    width: 1.6,
    dashed: false
  }
};

// Backend relationship types -> visual category (issue links are
// classified separately from their label).
const TYPE_CATEGORIES = {
  PART_OF: 'ownership',
  ASSIGNED_TO: 'ownership',
  REPORTED_BY: 'ownership',
  MEMBER_OF: 'ownership',

  LINKED_INCIDENT: 'operational',
  POTENTIALLY_RELATED_INCIDENT: 'operational',
  AFFECTS_SERVICE: 'operational',
  DEPENDS_ON: 'operational',

  LINKED_PULL_REQUEST: 'development',
  PART_OF_REPOSITORY: 'development',
  LINKED_DEPLOYMENT: 'development',

  DOCUMENT_MENTIONS_ISSUE: 'documentation',
  POTENTIALLY_RELATED_DOCUMENT: 'documentation',

  POTENTIALLY_RELATED_HISTORICAL_ISSUE: 'historical',

  ISSUE_LINK: 'related'
};

// Categories drawn without an arrow (symmetric relationships).
const UNDIRECTED_TYPES = new Set([
  'DOCUMENT_MENTIONS_ISSUE',
  'POTENTIALLY_RELATED_DOCUMENT'
]);

const LABELS = {
  PART_OF: 'Part of',
  ASSIGNED_TO: 'Assigned to',
  REPORTED_BY: 'Reported by',
  MEMBER_OF: 'Member of',
  CHILD_OF: 'Child of',
  HAS_SUBTASK: 'Has subtask',
  HAS_COMPONENT: 'Has component',
  TARGETS_RELEASE: 'Targets release',
  AFFECTS_VERSION: 'Affects version'
};

function normalizeRelationship(edge) {
  const label = (edge.label || edge.type || '').trim();
  const lower = label.toLowerCase();

  const result = {
    ...edge,
    original: edge,
    // displayLabel may be preset (for example by the Incident Memory
    // classification) and then wins over the generic label.
    displayLabel: edge.displayLabel || LABELS[edge.type] || label,
    category: 'structural',
    directional: true
  };

  // Normalize blocking relationships:
  // blocker -> blocked work item
  if (lower.includes('blocked by')) {
    return {
      ...result,
      source: edge.target,
      target: edge.source,
      displayLabel: 'Blocks',
      category: 'blocking'
    };
  }

  if (lower === 'blocks') {
    return {
      ...result,
      displayLabel: 'Blocks',
      category: 'blocking'
    };
  }

  if (
    lower === 'relates to' ||
    lower === 'related to' ||
    lower === 'related issue'
  ) {
    return {
      ...result,
      displayLabel: 'Relates to',
      category: 'related',
      directional: false
    };
  }

  if (TYPE_CATEGORIES[edge.type]) {
    result.category = TYPE_CATEGORIES[edge.type];
  }

  if (UNDIRECTED_TYPES.has(edge.type)) {
    result.directional = false;
  }

  return result;
}

export function buildGraphLayout(graph) {
  const rootId = graph.rootId;

  const groups = {
    ownership: [],
    blockers: [],
    related: [],
    additional: []
  };

  const nodes = [];
  const edges = [];

  const relationships = graph.edges.map(
    normalizeRelationship
  );

  const root = graph.nodes.find(
    node => node.id === rootId
  );

  function getRole(node) {
    if (node.id === rootId) return 'root';

    const connections = relationships.filter(edge =>
      (edge.source === rootId &&
        edge.target === node.id) ||
      (edge.target === rootId &&
        edge.source === node.id)
    );

    const blocksRoot = connections.some(edge =>
      edge.category === 'blocking' &&
      edge.source === node.id &&
      edge.target === rootId
    );

    if (blocksRoot) return 'blocker';

    if (
      ['PERSON', 'TEAM', 'PROJECT'].includes(node.type)
    ) {
      return 'ownership';
    }

    if (connections.length) return 'related';

    return 'additional';
  }

  function createNode(node, role, x, y) {
    return {
      id: node.id,
      type: 'entity',
      position: { x, y },
      draggable: true,

      data: {
        ...node,
        role,
        // Connection points, filled in when edges are built.
        handles: []
      }
    };
  }

  // Upstream blocking depth: 1 = blocks the root directly, 2 = blocks a
  // direct blocker, and so on. Used to lay transitive blockers out to the
  // LEFT of the blockers they block, so a chain reads A -> B -> root and
  // its arrows never have to pass behind the root card.
  const upstreamDepth = new Map([[rootId, 0]]);
  const queue = [rootId];

  while (queue.length) {
    const current = queue.shift();

    for (const relationship of relationships) {
      if (
        relationship.category === 'blocking' &&
        relationship.target === current &&
        !upstreamDepth.has(relationship.source)
      ) {
        upstreamDepth.set(
          relationship.source,
          upstreamDepth.get(current) + 1
        );
        queue.push(relationship.source);
      }
    }
  }

  // Transitive blockers grouped by depth (index = depth).
  const upstreamColumns = [];

  for (const node of graph.nodes) {
    if (node.id === rootId) continue;

    const role = getRole(node);
    const depth = upstreamDepth.get(node.id);

    if (role === 'blocker') {
      groups.blockers.push(node);
    } else if (role === 'additional' && depth >= 2) {
      // Keeps its "additional" role (it is not linked to the root), but
      // is positioned in the blocker chain.
      (upstreamColumns[depth] = upstreamColumns[depth] || []).push(node);
    } else {
      groups[role].push(node);
    }
  }

  // Stable positions between refreshes.
  [...Object.values(groups), ...upstreamColumns.filter(Boolean)]
    .forEach(items =>
      items.sort((a, b) =>
        String(a.label).localeCompare(String(b.label))
      )
    );

  // Splits a list into chunks of at most `size` items.
  const chunk = (items, size) =>
    Array.from(
      { length: Math.ceil(items.length / size) },
      (_, index) => items.slice(index * size, (index + 1) * size)
    );

  const columnCount = items =>
    Math.max(1, Math.ceil(items.length / MAX_PER_COLUMN));

  // Tallest column after wrapping determines where the root sits.
  const largestColumn = Math.max(
    Math.min(groups.blockers.length, MAX_PER_COLUMN),
    Math.min(groups.related.length, MAX_PER_COLUMN),
    Math.min(groups.additional.length, MAX_PER_COLUMN),
    ...upstreamColumns
      .filter(Boolean)
      .map(items => Math.min(items.length, MAX_PER_COLUMN)),
    1
  );

  const rootY =
    ROW_HEIGHT + 120 + ((largestColumn - 1) * ROW_HEIGHT) / 2;

  if (root) {
    nodes.push(
      createNode(root, 'root', 0, rootY)
    );
  }

  // Places a group as one or more vertical columns centred on the root,
  // starting at firstX and wrapping outwards in `direction` (-1 / +1).
  function placeColumns(items, role, firstX, direction) {
    const columns = chunk(items, MAX_PER_COLUMN);

    // Rows of the first (innermost) column, centred on the root.
    const firstStartY =
      rootY - (((columns[0]?.length || 1) - 1) * ROW_HEIGHT) / 2;

    columns.forEach((column, columnIndex) => {
      const x = firstX + direction * columnIndex * COLUMN_STEP;

      // Wrapped columns are shifted by half a row so their cards sit
      // level with the GAPS of the inner column: their edges towards the
      // root then run between the inner cards instead of behind them.
      const startY =
        columnIndex === 0
          ? firstStartY
          : firstStartY + (columnIndex % 2 ? ROW_HEIGHT / 2 : 0);

      column.forEach((node, index) => {
        nodes.push(
          createNode(
            node,
            role,
            x,
            startY + index * ROW_HEIGHT
          )
        );
      });
    });
  }

  placeColumns(groups.blockers, 'blocker', -COLUMN_GAP, -1);

  // Transitive blockers continue the chain leftwards, one depth level
  // after another, starting beyond the last direct-blocker column.
  let upstreamX =
    -COLUMN_GAP -
    (groups.blockers.length ? columnCount(groups.blockers) : 0) *
      COLUMN_STEP -
    120;

  upstreamColumns.forEach(items => {
    if (!items || !items.length) return;

    placeColumns(items, 'additional', upstreamX, -1);
    upstreamX -= columnCount(items) * COLUMN_STEP + 120;
  });

  placeColumns(groups.related, 'related', COLUMN_GAP, 1);

  // Unconnected context sits beyond the last related column.
  placeColumns(
    groups.additional,
    'additional',
    COLUMN_GAP +
      (groups.related.length ? columnCount(groups.related) : 0) *
        COLUMN_STEP +
      120,
    1
  );

  // Ownership wraps into centred rows stacked upwards above the root
  // (at most OWNERSHIP_PER_ROW per row), with the project and people
  // nearest the change and teams further up.
  const OWNERSHIP_TYPE_ORDER = { PROJECT: 0, PERSON: 1, TEAM: 2 };

  const ownership = [...groups.ownership].sort((a, b) =>
    (OWNERSHIP_TYPE_ORDER[a.type] ?? 3) - (OWNERSHIP_TYPE_ORDER[b.type] ?? 3) ||
    String(a.label).localeCompare(String(b.label))
  );

  chunk(ownership, OWNERSHIP_PER_ROW).forEach((row, rowIndex) => {
    row.forEach((node, index) => {
      const x = (index - (row.length - 1) / 2) * COLUMN_STEP;

      nodes.push(
        createNode(node, 'ownership', x, -rowIndex * ROW_HEIGHT)
      );
    });
  });

  const nodeMap = new Map(
    nodes.map(node => [node.id, node])
  );

  // ---------------------------------------------------------------------
  // Edges: one edge per backend relationship (no merging), each with its
  // own connection point on the card and its own routing lane, so that
  // parallel relationships never share a line.
  // ---------------------------------------------------------------------

  // Approximate connection point of a side, used only to order slots and
  // to group edges into corridors (React Flow computes exact positions).
  function sidePoint(node, side) {
    const { x, y } = node.position;

    switch (side) {
      case 'left': return { x, y: y + CARD_HEIGHT / 2 };
      case 'right': return { x: x + NODE_WIDTH, y: y + CARD_HEIGHT / 2 };
      case 'top': return { x: x + NODE_WIDTH / 2, y };
      default: return { x: x + NODE_WIDTH / 2, y: y + CARD_HEIGHT };
    }
  }

  const drafts = [];
  const seenIds = new Set();

  for (const relationship of relationships) {
    // Defensive: identical backend edges are drawn once.
    if (seenIds.has(relationship.id)) continue;
    seenIds.add(relationship.id);

    const sourceNode = nodeMap.get(relationship.source);
    const targetNode = nodeMap.get(relationship.target);

    if (!sourceNode || !targetNode || sourceNode === targetNode) continue;

    const dx = targetNode.position.x - sourceNode.position.x;
    const dy = targetNode.position.y - sourceNode.position.y;

    // Exit/enter on the sides facing each other.
    const horizontal = Math.abs(dx) >= Math.abs(dy);

    const sourceSide = horizontal
      ? (dx >= 0 ? 'right' : 'left')
      : (dy >= 0 ? 'bottom' : 'top');

    const targetSide = horizontal
      ? (dx >= 0 ? 'left' : 'right')
      : (dy >= 0 ? 'top' : 'bottom');

    drafts.push({
      relationship,
      sourceNode,
      targetNode,
      sourceSide,
      targetSide,
      horizontal
    });
  }

  // 1. Connection slots: every edge end gets its own point on the card
  //    side, ordered by where the other end is, so lines do not cross
  //    right at the card.
  const slots = new Map();

  drafts.forEach(draft => {
    [
      ['source', draft.sourceNode, draft.sourceSide, draft.targetNode, draft.targetSide],
      ['target', draft.targetNode, draft.targetSide, draft.sourceNode, draft.sourceSide]
    ].forEach(([end, node, side, otherNode, otherSide]) => {
      const key = `${node.id}|${side}`;
      const other = sidePoint(otherNode, otherSide);

      if (!slots.has(key)) slots.set(key, []);

      slots.get(key).push({
        draft,
        end,
        side,
        order: side === 'left' || side === 'right' ? other.y : other.x
      });
    });
  });

  for (const [key, list] of slots) {
    const node = nodeMap.get(key.slice(0, key.lastIndexOf('|')));

    list.sort((a, b) => a.order - b.order);

    list.forEach((slot, index) => {
      const handleId = `${slot.side}-${slot.end}-${index}`;

      // Evenly spaced along the side (percent of the card edge).
      const offset = ((index + 1) / (list.length + 1)) * 100;

      node.data.handles.push({
        id: handleId,
        type: slot.end,
        side: slot.side,
        offset
      });

      slot.draft[`${slot.end}Handle`] = handleId;
    });
  }

  // 2. Routing lanes: edges whose middle segment would fall in the same
  //    corridor are spread apart so they run side by side, not on top of
  //    each other.
  const corridors = new Map();

  drafts.forEach(draft => {
    const from = sidePoint(draft.sourceNode, draft.sourceSide);
    const to = sidePoint(draft.targetNode, draft.targetSide);

    const middle = draft.horizontal
      ? (from.x + to.x) / 2
      : (from.y + to.y) / 2;

    const key = `${draft.horizontal ? 'h' : 'v'}:${Math.round(middle / 40)}`;

    draft.sortKey = draft.horizontal
      ? (from.y + to.y) / 2
      : (from.x + to.x) / 2;

    if (!corridors.has(key)) corridors.set(key, []);
    corridors.get(key).push(draft);
  });

  for (const list of corridors.values()) {
    list.sort((a, b) => a.sortKey - b.sortKey);

    const spacing = Math.min(LANE_SPACING, MAX_LANE_SPREAD / list.length);

    list.forEach((draft, index) => {
      draft.laneOffset = (index - (list.length - 1) / 2) * spacing;
    });
  }

  // 3. React Flow edges.
  for (const draft of drafts) {
    const { relationship } = draft;
    const appearance = RELATIONSHIP_STYLES[relationship.category];

    edges.push({
      id: relationship.id,
      source: relationship.source,
      target: relationship.target,

      sourceHandle: draft.sourceHandle,
      targetHandle: draft.targetHandle,

      // Custom smooth-step edge with a per-edge lane (see LaneEdge.js).
      type: 'lane',

      label: relationship.displayLabel,

      markerEnd: relationship.directional
        ? {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: appearance.color
          }
        : undefined,

      style: {
        stroke: appearance.color,
        strokeWidth: appearance.width,
        strokeDasharray: appearance.dashed
          ? '6 4'
          : undefined
      },

      labelStyle: {
        fontSize: 12,
        fontWeight: 700,
        fill: appearance.color
      },

      labelBgStyle: {
        fill: '#FFFFFF',
        fillOpacity: 1,
        stroke: appearance.color,
        strokeOpacity: 0.25,
        strokeWidth: 0.8
      },

      labelBgPadding: [8, 5],
      labelBgBorderRadius: 5,

      interactionWidth: 24,

      data: {
        // Kept as a list for the inspector and overlay matching.
        relationships: [relationship.original],

        category: relationship.category,
        blocker: relationship.category === 'blocking',
        horizontal: draft.horizontal,
        laneOffset: draft.laneOffset || 0
      }
    });
  }

  return { nodes, edges };
}
