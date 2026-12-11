
import { MarkerType } from '@xyflow/react';

const NODE_WIDTH = 240;
const ROW_HEIGHT = 170;
const COLUMN_GAP = 440;

// Ownership grid above the change.
const OWNERSHIP_PER_ROW = 4;
const OWNERSHIP_ROW_HEIGHT = 120;

const RELATIONSHIP_STYLES = {
  blocking: {
    color: '#C9372C',
    width: 2,
    dashed: false
  },
  related: {
    color: '#6554C0',
    width: 1.6,
    dashed: true
  },
  ownership: {
    color: '#8590A2',
    width: 1.5,
    dashed: false
  },
  structural: {
    color: '#008DA6',
    width: 1.5,
    dashed: false
  }
};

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

  if (
    [
      'PART_OF',
      'ASSIGNED_TO',
      'REPORTED_BY',
      'MEMBER_OF'
    ].includes(edge.type)
  ) {
    result.category = 'ownership';
  }

  if (edge.type === 'ISSUE_LINK') {
    result.category = 'related';
  }

  if (
  [
    'DOCUMENT_MENTIONS_ISSUE',
    'POTENTIALLY_RELATED_DOCUMENT'
  ].includes(edge.type)
) {
  result.category = 'related';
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
        activeHandles: []
      }
    };
  }

  for (const node of graph.nodes) {
    if (node.id === rootId) continue;

    const role = getRole(node);

    if (role === 'blocker') {
      groups.blockers.push(node);
    } else {
      groups[role].push(node);
    }
  }

  // Stable positions between refreshes.
  Object.values(groups).forEach(items =>
    items.sort((a, b) =>
      String(a.label).localeCompare(String(b.label))
    )
  );

  const largestColumn = Math.max(
    groups.blockers.length,
    groups.related.length,
    groups.additional.length,
    1
  );

  const rootY =
    280 + ((largestColumn - 1) * ROW_HEIGHT) / 2;

  if (root) {
    nodes.push(
      createNode(root, 'root', 0, rootY)
    );
  }

  function placeColumn(items, role, x) {
    const startY =
      rootY - ((items.length - 1) * ROW_HEIGHT) / 2;

    items.forEach((node, index) => {
      nodes.push(
        createNode(
          node,
          role,
          x,
          startY + index * ROW_HEIGHT
        )
      );
    });
  }

  placeColumn(
    groups.blockers,
    'blocker',
    -COLUMN_GAP
  );

  placeColumn(
    groups.related,
    'related',
    COLUMN_GAP
  );

  placeColumn(
    groups.additional,
    'additional',
    COLUMN_GAP * 2
  );

  // Ownership (project, people, teams) sits above the change as a compact
  // grid instead of one long row: at most OWNERSHIP_PER_ROW per row, with
  // the project and people nearest the change and teams further up.
  const OWNERSHIP_TYPE_ORDER = { PROJECT: 0, PERSON: 1, TEAM: 2 };

  const ownership = [...groups.ownership].sort((a, b) =>
    (OWNERSHIP_TYPE_ORDER[a.type] ?? 3) - (OWNERSHIP_TYPE_ORDER[b.type] ?? 3) ||
    String(a.label).localeCompare(String(b.label))
  );

  ownership.forEach((node, index) => {
    const row = Math.floor(index / OWNERSHIP_PER_ROW);

    const rowSize = Math.min(
      OWNERSHIP_PER_ROW,
      ownership.length - row * OWNERSHIP_PER_ROW
    );

    const column = index % OWNERSHIP_PER_ROW;

    const x =
      (column - (rowSize - 1) / 2) * (NODE_WIDTH + 80);

    // Row 0 is closest to the change; later rows stack upwards.
    const y = -row * OWNERSHIP_ROW_HEIGHT;

    nodes.push(
      createNode(node, 'ownership', x, y)
    );
  });

  const nodeMap = new Map(
    nodes.map(node => [node.id, node])
  );

  // Consolidate parallel edges without losing evidence.
  const groupedEdges = new Map();

  for (const relationship of relationships) {
    let { source, target } = relationship;

    // Undirected relationships can share a canonical order.
    if (
      !relationship.directional &&
      source.localeCompare(target) > 0
    ) {
      [source, target] = [target, source];
    }

    const key = JSON.stringify([
      source,
      target,
      relationship.category,
      relationship.directional
    ]);

    if (!groupedEdges.has(key)) {
      groupedEdges.set(key, {
        source,
        target,
        items: []
      });
    }

    groupedEdges.get(key).items.push(relationship);
  }

  for (const [key, group] of groupedEdges) {
    const first = group.items[0];

    const sourceNode = nodeMap.get(group.source);
    const targetNode = nodeMap.get(group.target);

    if (!sourceNode || !targetNode) continue;

    const dx =
      targetNode.position.x - sourceNode.position.x;

    const dy =
      targetNode.position.y - sourceNode.position.y;

    let sourceHandle;
    let targetHandle;

    if (Math.abs(dx) >= Math.abs(dy)) {
      sourceHandle =
        dx >= 0 ? 'right-out' : 'left-out';

      targetHandle =
        dx >= 0 ? 'left-in' : 'right-in';
    } else {
      sourceHandle =
        dy >= 0 ? 'bottom-out' : 'top-out';

      targetHandle =
        dy >= 0 ? 'top-in' : 'bottom-in';
    }

    sourceNode.data.activeHandles.push(sourceHandle);
    targetNode.data.activeHandles.push(targetHandle);

    const labels = [...new Set(
      group.items.map(item => item.displayLabel)
    )];

    const appearance =
      RELATIONSHIP_STYLES[first.category];

    edges.push({
      id: key,
      source: group.source,
      target: group.target,

      sourceHandle,
      targetHandle,

      type: 'smoothstep',

      label: labels.join(' / '),

      pathOptions: {
        borderRadius: 14,
        offset: 35
      },

      markerEnd: first.directional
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
        fontSize: 11,
        fontWeight: 600,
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
        relationships: group.items.map(
          item => item.original
        ),

        category: first.category,
        blocker: first.category === 'blocking'
      }
    });
  }

  return { nodes, edges };
}
