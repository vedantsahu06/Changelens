/**
 * Presentation helpers for M2 — Incident Memory results.
 *
 * Risk conclusions come from the backend module. These helpers only map
 * the shared module-result format onto existing UI structures.
 */


const SEVERITY_TONE = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
  informational: 'neutral',
  unknown: 'warning'
};


const CATEGORY_TYPE = {
  'previous-incident': 'incident',
  'prior-failure': 'incident',
  'recurrence-alert': 'historical',
  'relevant-postmortem': 'historical',
  'similar-historical-issue': 'historical',
  'recurrence-after-fix': 'incident',
  'coverage-gap': 'warning'
};


/**
 * Maps M2 findings onto the Overview "Key findings" format.
 */
export function selectIncidentMemoryFindings(result) {

  if (!result || !Array.isArray(result.findings)) {
    return [];
  }

  const checkTitles = new Map(
    (result.data?.preventionChecks || []).map(check => [
      check.id,
      check.title
    ])
  );

  return result.findings.map(finding => {

    const prevention = (finding.preventionCheckIds || [])
      .map(id => checkTitles.get(id))
      .filter(Boolean);

    return {

    id: finding.id,

    type: CATEGORY_TYPE[finding.category] || 'historical',

    severity: SEVERITY_TONE[finding.severity] || 'neutral',

    title: finding.title,

    description: [
      `Incident Memory · ${finding.severity}`,
      finding.description || '',
      prevention.length > 0 ? `Prevention: ${prevention.join(', ')}` : ''
    ]
      .filter(Boolean)
      .join(' · '),

    evidence: finding.evidenceRefs || [],

    destination: 'evidence',

    evidenceCategory: 'incident-memory'

    };

  });

}


/**
 * Builds the subgraph shown by the "Incident History" graph view.
 *
 * Only nodes and edges highlighted by the M2 graph overlay are kept, so
 * the view shows the historical context without every relationship.
 */
export function selectIncidentHistoryGraph(graph, result) {

  const overlay = result?.graphOverlay;

  if (
    !graph ||
    !Array.isArray(graph.nodes) ||
    !overlay ||
    overlay.highlightedNodeIds.length === 0
  ) {
    return null;
  }

  const nodeIds = new Set(overlay.highlightedNodeIds);

  const edgeIds = new Set(overlay.highlightedEdgeIds);

  const annotations = new Map(
    (overlay.annotations || []).map(annotation => [
      annotation.targetId,
      annotation
    ])
  );

  const nodes = graph.nodes
    .filter(node => nodeIds.has(node.id))
    .map(node => {

      const annotation = annotations.get(node.id);

      return annotation
        ? {
            ...node,
            data: {
              ...node.data,
              incidentMemory: annotation
            }
          }
        : node;

    });

  const edges = (graph.edges || []).filter(edge =>
    edgeIds.has(edge.id)
  );

  return {
    ...graph,
    nodes,
    edges,
    statistics: {
      ...graph.statistics,
      nodeCount: nodes.length,
      edgeCount: edges.length
    }
  };

}
