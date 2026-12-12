/**
 * Graph overlay for M5 — Release Confidence ("Release Readiness" view).
 *
 * The architecture asks the M5 graph view to show the remaining risk and
 * unresolved dependency paths. The overlay highlights the M0 entities that
 * carry an open release condition, labels each with its most serious gate
 * and keeps the impact and history paths (from M1 and M2) that connect
 * them to the change. Only stable M0 identifiers are used; entities that
 * are missing from the graph are reported, never invented.
 */

import {
  GATES,
  SEVERITY_ORDER
} from '../config/release-confidence.config.js';


const NODE_LABELS = {
  blocker: 'Blocks release',
  warning: 'Open before release',
  unknown: 'Not verified',
  advisory: 'Advisory',
  passed: 'Cleared'
};


function worst(values, order) {

  return [...values].sort((left, right) => order.indexOf(left) - order.indexOf(right))[0] || null;

}


export function buildGraphOverlay({ graph, change, conditions, verdict, m1, m2 }) {

  const overlay = {
    highlightedNodeIds: [],
    highlightedEdgeIds: [],
    annotations: []
  };

  if (!graph || !Array.isArray(graph.nodes)) {
    return { overlay, unresolvedNodeIds: [] };
  }

  const nodeIds = new Set(graph.nodes.map(node => node.id));

  const highlighted = new Set();

  const unresolved = new Set();

  const perNode = new Map();


  if (change.nodeId && nodeIds.has(change.nodeId)) {
    highlighted.add(change.nodeId);
  }


  for (const condition of conditions) {

    // Cleared conditions are not remaining risk.
    if (condition.gate === 'passed') continue;

    for (const nodeId of condition.entityIds || []) {

      if (!nodeIds.has(nodeId)) {
        unresolved.add(nodeId);
        continue;
      }

      highlighted.add(nodeId);

      if (nodeId === change.nodeId) continue;

      if (!perNode.has(nodeId)) perNode.set(nodeId, []);

      perNode.get(nodeId).push(condition);

    }

  }


  for (const [nodeId, members] of perNode) {

    const gate = worst(members.map(condition => condition.gate), GATES);

    const severity = gate === 'unknown'
      ? 'unknown'
      : worst(members.map(condition => condition.severity), SEVERITY_ORDER) || 'medium';

    overlay.annotations.push({
      targetType: 'node',
      targetId: nodeId,
      nodeId,
      kind: 'release-condition',
      gate,
      severity: gate === 'advisory' ? 'low' : severity,
      conditionIds: members.map(condition => condition.id),
      conditionTitles: members.map(condition => condition.title).slice(0, 3),
      label: members.length > 1
        ? `${NODE_LABELS[gate]} · ${members.length} conditions`
        : NODE_LABELS[gate]
    });

  }


  if (change.nodeId && highlighted.has(change.nodeId)) {

    overlay.annotations.push({
      targetType: 'node',
      targetId: change.nodeId,
      nodeId: change.nodeId,
      kind: 'release-verdict',
      gate: null,
      severity: verdict.verdict === 'blocked' ? 'high' : verdict.verdict === 'ready' ? 'informational' : 'medium',
      label: verdict.label
    });

  }


  // Unresolved dependency and history paths: edges M1 and M2 resolved,
  // limited to edges between highlighted entities.

  const edgesById = new Map((graph.edges || []).map(edge => [edge.id, edge]));

  const candidates = new Set([
    ...(m1?.graphOverlay?.highlightedEdgeIds || []),
    ...(m2?.graphOverlay?.highlightedEdgeIds || [])
  ]);

  for (const edgeId of candidates) {

    const edge = edgesById.get(edgeId);

    if (edge && highlighted.has(edge.source) && highlighted.has(edge.target)) {
      overlay.highlightedEdgeIds.push(edgeId);
    }

  }

  overlay.highlightedNodeIds = [...highlighted];

  return {
    overlay,
    unresolvedNodeIds: [...unresolved]
  };

}
