/**
 * Graph overlay for M4 — Remediation Intelligence ("Mitigation Map").
 *
 * The architecture asks the M4 graph view to show "risks mapped to
 * proposed mitigation actions". The overlay highlights the M0 graph
 * entities that carry an open risk and annotates each one with the
 * actions that mitigate it. Overlays reference stable M0 node and edge
 * identifiers only; entities missing from the graph are reported, never
 * invented.
 */

import {
  worstSeverity
} from './prioritization.service.js';


export function buildGraphOverlay({ graph, change, risks, actions, m1, m2 }) {

  const overlay = {
    highlightedNodeIds: [],
    highlightedEdgeIds: [],
    annotations: []
  };

  if (!graph || !Array.isArray(graph.nodes)) {
    return { overlay, unresolvedNodeIds: [] };
  }

  const nodeIds = new Set(graph.nodes.map(node => node.id));

  const actionsById = new Map(actions.map(action => [action.id, action]));

  const highlighted = new Set();

  const unresolved = new Set();

  const perNode = new Map();


  // Root change node: it carries the plan.

  if (change.nodeId && nodeIds.has(change.nodeId)) {
    highlighted.add(change.nodeId);
  }


  for (const risk of risks) {

    if (risk.status === 'addressed') continue;

    for (const nodeId of risk.entityIds || []) {

      if (!nodeIds.has(nodeId)) {
        unresolved.add(nodeId);
        continue;
      }

      highlighted.add(nodeId);

      // The root node is on every path; annotate it with the plan instead
      // of every risk.
      if (nodeId === change.nodeId) continue;

      if (!perNode.has(nodeId)) perNode.set(nodeId, { risks: [], actionIds: new Set() });

      const entry = perNode.get(nodeId);

      entry.risks.push(risk);

      for (const actionId of risk.actionIds || []) entry.actionIds.add(actionId);

    }

  }


  for (const [nodeId, entry] of perNode) {

    const nodeActions = [...entry.actionIds]
      .map(id => actionsById.get(id))
      // Release-wide containment (staged rollout, rollback, monitoring)
      // is not specific to this node, so it is not counted on it.
      .filter(action => action && action.status !== 'done' && action.basis !== 'containment' && action.type !== 'rollout' && action.type !== 'monitoring')
      .sort((left, right) => left.rank - right.rank);

    const riskCount = entry.risks.length;

    const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

    overlay.annotations.push({
      targetType: 'node',
      targetId: nodeId,
      // nodeId is the key the panel's graph reads (same as M1).
      nodeId,
      kind: 'mitigation',
      severity: worstSeverity(entry.risks.map(risk => risk.severity)) || 'unknown',
      riskIds: entry.risks.map(risk => risk.id),
      riskTitles: entry.risks.map(risk => risk.title).slice(0, 3),
      actionIds: nodeActions.map(action => action.id),
      actions: nodeActions.slice(0, 3).map(action => ({
        id: action.id,
        title: action.title,
        priority: action.priority.level
      })),
      // Short badge text; the first action is in topAction.
      riskCount,
      label: nodeActions.length === 0
        ? ([...entry.actionIds].every(id => actionsById.get(id)?.status === 'done')
          ? 'Addressed'
          : `${plural(riskCount, 'risk')} · release plan`)
        : `${plural(riskCount, 'risk')} · ${plural(nodeActions.length, 'action')}`,
      topAction: nodeActions[0]?.title || null
    });

  }


  if (change.nodeId && highlighted.has(change.nodeId)) {

    const open = actions.filter(action => action.status !== 'done');

    overlay.annotations.push({
      targetType: 'node',
      targetId: change.nodeId,
      nodeId: change.nodeId,
      kind: 'mitigation-plan',
      severity: worstSeverity(open.map(action => action.riskSeverity)) || 'informational',
      actionIds: open.map(action => action.id),
      actions: open.slice(0, 3).map(action => ({
        id: action.id,
        title: action.title,
        priority: action.priority.level
      })),
      label: open.length === 0
        ? 'No open actions'
        : `${open.length} open action${open.length === 1 ? '' : 's'}`,
      topAction: open[0]?.title || null
    });

  }


  // Edges: the impact and history paths M1 and M2 already resolved,
  // limited to edges between highlighted entities.

  const edgesById = new Map((graph.edges || []).map(edge => [edge.id, edge]));

  const candidateEdges = new Set([
    ...(m1?.graphOverlay?.highlightedEdgeIds || []),
    ...(m2?.graphOverlay?.highlightedEdgeIds || [])
  ]);

  for (const edgeId of candidateEdges) {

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
