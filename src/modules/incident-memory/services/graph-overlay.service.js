/**
 * Graph overlay construction for M2 — Incident Memory.
 *
 * The architecture requires overlays to reference stable M0 entity and
 * relationship identifiers. This service therefore never creates new
 * nodes or edges: it only highlights identifiers that already exist in
 * the snapshot graph built by M0, and annotates them with M2 context.
 *
 * Historical relationships inferred by M2 (for example SIMILAR_TO) are
 * returned separately in module data, so they are never mistaken for
 * native Jira or Teamwork Graph relationships.
 */


const MAX_HIGHLIGHTED_EDGES = 80;


export function buildGraphOverlay({
  graph,
  change,
  matches,
  postmortems,
  patterns,
  verifiedOutcomes = []
}) {

  const overlay = {
    highlightedNodeIds: [],
    highlightedEdgeIds: [],
    annotations: []
  };

  const unresolvedNodeIds = [];


  if (!graph || !Array.isArray(graph.nodes)) {

    return {
      overlay,
      unresolvedNodeIds
    };

  }


  const nodeIds = new Set(graph.nodes.map(node => node.id));

  const highlighted = new Set();


  function highlight(nodeId, annotation) {

    if (!nodeId) return;

    if (!nodeIds.has(nodeId)) {
      unresolvedNodeIds.push(nodeId);
      return;
    }

    highlighted.add(nodeId);

    if (annotation) {
      overlay.annotations.push({
        targetType: 'node',
        targetId: nodeId,
        ...annotation
      });
    }

  }


  // The change itself anchors the view.

  highlight(change.nodeId, {
    kind: 'change',
    label: 'Change under review'
  });


  // Recurrence alerts annotate every record that shares the pattern.

  const recurrenceByKey = new Map();

  for (const pattern of patterns) {

    if (!pattern.presentInChange) continue;

    for (const key of pattern.recordKeys) {

      const labels = recurrenceByKey.get(key) || [];

      labels.push(pattern.label);

      recurrenceByKey.set(key, labels);

    }

  }


  for (const { record, similarity } of matches) {

    const recurrence = recurrenceByKey.get(record.key);

    highlight(record.nodeId, {

      kind: recurrence
        ? 'recurrence'
        : record.recordClass === 'DOWNSTREAM'
          ? 'downstream-risk'
          : record.recordClass === 'OPEN_RELATED'
            ? 'open-related'
            : record.recordType === 'INCIDENT'
              ? 'previous-incident'
              : 'historical-match',

      label: recurrence
        ? `Recurring pattern: ${recurrence.join(', ')}`
        : record.recordClass === 'DOWNSTREAM'
          ? 'Downstream work that depends on this change'
          : record.recordClass === 'OPEN_RELATED'
            ? 'Related issue raised after this change'
            : `${similarity.tier} historical match (${similarity.score})`,

      relevanceScore: similarity.score,

      relationship: record.relationship

    });


    // Services affected by the matched incident.

    for (const serviceId of record.serviceIds) {
      highlight(`service:${serviceId}`, null);
    }


    // Implementation evidence (pull requests) for the matched record.

    for (const pr of record.pullRequests) {
      highlight(pr.nodeId, null);
    }

  }


  for (const postmortem of postmortems) {

    // Supplemental pages are not in the M0 graph and are not highlighted.

    if (postmortem.inContextGraph === false) continue;

    highlight(postmortem.nodeId, {
      kind: 'postmortem',
      label: 'Relevant postmortem'
    });

  }


  // S3 verified outcomes from earlier changes are connections to retained
  // knowledge, highlighted only when the source issue is already in the
  // graph (the graph is never extended with invented nodes).
  for (const outcome of verifiedOutcomes) {

    const nodeId = outcome.sourceIssueKey ? `issue:${outcome.sourceIssueKey}` : null;

    if (!nodeId || !nodeIds.has(nodeId)) continue;

    if (highlighted.has(nodeId)) continue;

    highlight(nodeId, {
      kind: 'retained-knowledge',
      label: 'Retained verified outcome from an earlier change',
      outcomeId: outcome.id,
      relevanceScore: outcome.relevanceScore
    });

  }


  overlay.highlightedNodeIds = Array.from(highlighted);


  // Highlight existing edges whose endpoints are both highlighted.

  for (const edge of graph.edges || []) {

    if (overlay.highlightedEdgeIds.length >= MAX_HIGHLIGHTED_EDGES) {
      break;
    }

    if (
      edge?.id &&
      highlighted.has(edge.source) &&
      highlighted.has(edge.target)
    ) {
      overlay.highlightedEdgeIds.push(edge.id);
    }

  }


  return {
    overlay,
    unresolvedNodeIds: [...new Set(unresolvedNodeIds)]
  };

}
