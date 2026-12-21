/**
 * Pure hierarchical expansion helpers for the ChangeLens context graph.
 *
 * The M0 graph is a general directed graph, not a tree: nodes can be reached
 * by multiple parents, edges can point back to ancestors, and some
 * relationships are undirected in meaning (for example "relates to"). The
 * helpers below derive a cycle-safe hierarchy from the existing directed
 * relationships without copying or mutating the graph data.
 *
 * Levels are shortest directed distances from the root:
 *
 *   root           -> level 0
 *   direct child   -> level 1
 *   child of L1    -> level 2
 *   ...
 *
 * A node is visible when the root is visible and every edge on at least one
 * path from the root to it starts at an expanded node. Root visibility is
 * unconditional; collapsing the root hides its children while keeping the
 * root on screen. Because visibility is computed with a visited set, shared
 * nodes are never duplicated and cycles cannot cause infinite traversal.
 */

function validId(value) {
  return typeof value === 'string' && value.length > 0;
}


/**
 * Builds the immutable hierarchy/level index for a graph.
 *
 * The returned object is a lookup aid only. It never removes nodes or edges
 * from the underlying graph.
 */
export function buildExpansionGraph(graph) {

  const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];

  const nodesById = new Map();
  const nodeOrder = [];

  for (const node of rawNodes) {
    if (!node || !validId(node.id) || nodesById.has(node.id)) continue;
    nodesById.set(node.id, node);
    nodeOrder.push(node.id);
  }

  const childrenById = new Map(nodeOrder.map(id => [id, []]));
  const parentsById = new Map(nodeOrder.map(id => [id, []]));

  const edges = [];

  for (const edge of rawEdges) {
    if (
      !edge ||
      !validId(edge.source) ||
      !validId(edge.target) ||
      edge.source === edge.target ||
      !nodesById.has(edge.source) ||
      !nodesById.has(edge.target)
    ) {
      continue;
    }

    edges.push(edge);

    const children = childrenById.get(edge.source);
    const parents = parentsById.get(edge.target);

    // Every distinct relationship edge is preserved in `edges`, but a child
    // is listed once per parent so parallel relationships do not duplicate
    // traversal work or render duplicate entities.
    if (!children.includes(edge.target)) children.push(edge.target);
    if (!parents.includes(edge.source)) parents.push(edge.source);
  }

  const rootId =
    validId(graph?.rootId) && nodesById.has(graph.rootId)
      ? graph.rootId
      : nodeOrder[0] || null;

  // Shortest directed distance from the root. Shared nodes take their first
  // (shortest) level; cycles are skipped because a node is visited once.
  const levelsById = new Map();
  let maxLevel = 0;

  if (rootId) {
    levelsById.set(rootId, 0);
    const queue = [rootId];
    let head = 0;

    while (head < queue.length) {
      const current = queue[head++];
      const currentLevel = levelsById.get(current);

      for (const child of childrenById.get(current) || []) {
        if (levelsById.has(child)) continue;

        const childLevel = currentLevel + 1;
        levelsById.set(child, childLevel);
        if (childLevel > maxLevel) maxLevel = childLevel;
        queue.push(child);
      }
    }

    // Some existing ChangeLens relationships point into an already visible
    // node (for example "other work assigned to this person" points from
    // the work item to the person). Those nodes would otherwise be
    // unreachable when walking only outgoing edges. Attach any still-
    // unreachable node that is connected to the reachable hierarchy through
    // either edge direction, using the reachable neighbour as its parent.
    // Directed paths always keep their directed levels from above.
    if (levelsById.size < nodesById.size) {
      const fallbackQueue = [...levelsById.keys()];
      let fallbackHead = 0;

      while (fallbackHead < fallbackQueue.length) {
        const current = fallbackQueue[fallbackHead++];
        const currentLevel = levelsById.get(current);

        const neighbors = [
          ...(childrenById.get(current) || []),
          ...(parentsById.get(current) || [])
        ];

        for (const neighbor of neighbors) {
          if (levelsById.has(neighbor)) continue;

          const neighborLevel = currentLevel + 1;
          levelsById.set(neighbor, neighborLevel);
          if (neighborLevel > maxLevel) maxLevel = neighborLevel;

          if (!childrenById.get(current).includes(neighbor)) {
            childrenById.get(current).push(neighbor);
          }

          if (!parentsById.get(neighbor).includes(current)) {
            parentsById.get(neighbor).push(current);
          }

          fallbackQueue.push(neighbor);
        }
      }
    }
  }

  return {
    rootId,
    nodeOrder,
    nodesById,
    edges,
    childrenById,
    parentsById,
    levelsById,
    maxLevel
  };

}


/**
 * The initial expansion state: the root is expanded, every other node is
 * collapsed. This yields Level 0 + Level 1 only.
 */
export function initialExpandedIds(expansion) {

  return new Set(expansion?.rootId ? [expansion.rootId] : []);

}


/**
 * Computes the stable IDs of nodes currently visible for an expansion set.
 *
 * Expanded leaves have no children, so they contribute nothing. Expanded
 * IDs whose nodes are hidden are ignored until the node becomes visible
 * again (and are normally pruned on collapse).
 */
export function visibleNodeIds(expansion, expandedIds) {

  const expanded = expandedIds instanceof Set ? expandedIds : new Set(expandedIds || []);
  const visible = new Set();

  if (!expansion?.rootId || !expansion.nodesById?.has(expansion.rootId)) {
    return visible;
  }

  visible.add(expansion.rootId);

  const queue = [expansion.rootId];
  const processed = new Set();
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];

    if (processed.has(current)) continue;
    processed.add(current);

    if (!expanded.has(current)) continue;

    for (const child of expansion.childrenById.get(current) || []) {
      if (visible.has(child)) continue;
      visible.add(child);
      queue.push(child);
    }
  }

  return visible;

}


/**
 * Returns a filtered copy of the graph containing only visible nodes and
 * edges whose endpoints are both visible. The original graph is untouched.
 */
export function selectVisibleGraph(graph, expansion, expandedIds) {

  if (!graph) {
    return {
      rootId: expansion?.rootId || null,
      nodes: [],
      edges: []
    };
  }

  const visible = visibleNodeIds(expansion, expandedIds);
  const seenNodes = new Set();

  const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter(node => {
    if (!node || !validId(node.id) || seenNodes.has(node.id)) return false;
    if (!visible.has(node.id)) return false;
    seenNodes.add(node.id);
    return true;
  });

  const edges = (Array.isArray(graph.edges) ? graph.edges : []).filter(edge =>
    edge &&
    edge.source !== edge.target &&
    visible.has(edge.source) &&
    visible.has(edge.target) &&
    seenNodes.has(edge.source) &&
    seenNodes.has(edge.target)
  );

  return {
    ...graph,
    rootId: expansion?.rootId || graph.rootId || null,
    nodes,
    edges
  };

}


export function hasChildren(expansion, nodeId) {

  return Boolean((expansion?.childrenById?.get(nodeId) || []).length);

}


export function nodeLevel(expansion, nodeId) {

  return expansion?.levelsById?.has(nodeId)
    ? expansion.levelsById.get(nodeId)
    : null;

}


/**
 * Returns the visual expansion indicator for a node:
 *   'minus'  expanded (direct children are shown)
 *   'plus'   collapsed and has children that can be revealed
 *   null     leaf node (no expansion control)
 */
export function expansionIndicator(expansion, expandedIds, nodeId) {

  if (!hasChildren(expansion, nodeId)) return null;

  return expandedIds instanceof Set && expandedIds.has(nodeId)
    ? 'minus'
    : 'plus';

}


/**
 * Toggles expansion for one stable node ID only.
 *
 * Expanding adds just that node's expansion state; deeper states stay as
 * they are. Collapsing removes the node's state, recomputes visibility and
 * drops expansion state for every node that is no longer visible, so
 * re-expanding shows only direct children again. Shared nodes that remain
 * visible through another expanded parent keep their state.
 */
export function toggleNodeExpansion(expansion, expandedIds, nodeId) {

  const current = expandedIds instanceof Set
    ? new Set(expandedIds)
    : new Set(expandedIds || []);

  if (!expansion?.rootId || !expansion.nodesById?.has(nodeId)) {
    return {
      expandedIds: current,
      visibleIds: visibleNodeIds(expansion, current),
      changed: false,
      expanded: current.has(nodeId)
    };
  }

  const visibleBefore = visibleNodeIds(expansion, current);

  if (!visibleBefore.has(nodeId)) {
    return {
      expandedIds: current,
      visibleIds: visibleBefore,
      changed: false,
      expanded: current.has(nodeId)
    };
  }

  if (current.has(nodeId)) {
    current.delete(nodeId);

    const visibleIds = visibleNodeIds(expansion, current);

    // Remove expansion state of all hidden nodes (especially descendants
    // hidden by this collapse), so a later re-expand does not restore them.
    for (const id of [...current]) {
      if (!visibleIds.has(id)) current.delete(id);
    }

    return {
      expandedIds: current,
      visibleIds,
      changed: true,
      expanded: false
    };
  }

  if (!hasChildren(expansion, nodeId)) {
    return {
      expandedIds: current,
      visibleIds: visibleBefore,
      changed: false,
      expanded: false
    };
  }

  current.add(nodeId);

  return {
    expandedIds: current,
    visibleIds: visibleNodeIds(expansion, current),
    changed: true,
    expanded: true
  };

}


/**
 * Collects the given stable node IDs and their ancestors in the hierarchy.
 * Used to keep the path to highlighted overlay entities available while the
 * graph is still collapsed to its initial Levels 0 and 1.
 */
export function withAncestors(expansion, nodeIds) {

  const result = new Set();

  if (!expansion?.nodesById || !expansion.rootId) return result;

  const queue = [];
  const visited = new Set();

  for (const id of nodeIds || []) {
    if (validId(id) && expansion.nodesById.has(id) && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }

  if (expansion.nodesById.has(expansion.rootId)) {
    result.add(expansion.rootId);
  }

  let head = 0;

  while (head < queue.length) {
    const id = queue[head++];
    result.add(id);

    for (const parent of expansion.parentsById.get(id) || []) {
      if (!visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }

  return result;

}


/**
 * Applies the existing overlay "focused" view without cutting off the
 * hierarchical path to highlighted entities. Only nodes already present in
 * the supplied (expansion-filtered) graph are kept.
 */
export function filterFocusedGraph(graph, expansion, highlightedNodeIds) {

  if (!graph) return graph;

  const allowed = withAncestors(expansion, highlightedNodeIds);

  if (expansion?.rootId) allowed.add(expansion.rootId);

  const nodes = (graph.nodes || []).filter(node => allowed.has(node.id));

  const nodeIds = new Set(nodes.map(node => node.id));

  const edges = (graph.edges || []).filter(edge =>
    nodeIds.has(edge.source) && nodeIds.has(edge.target)
  );

  return {
    ...graph,
    nodes,
    edges
  };

}
