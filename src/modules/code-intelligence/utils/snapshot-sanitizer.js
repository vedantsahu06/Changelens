/**
 * Removes Bitbucket-derived code evidence from a snapshot when the current
 * user no longer has an authorized connection.
 *
 * Persisted snapshots are immutable historical records, so revocation does
 * not rewrite them. Instead, every read path that returns code evidence
 * passes through this helper: removing `codeContext`, marking the Bitbucket
 * source unavailable, and dropping graph entities/edges that were added by
 * Bitbucket avoids exposing file paths, symbols or diffs after disconnect.
 */

function clone(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}


export function hasCodeEvidence(snapshot) {
  return Boolean(
    snapshot?.context?.codeContext ||
    (snapshot?.graph?.nodes || []).some(node =>
      Array.isArray(node?.sources) && node.sources.includes('bitbucket')
    )
  );
}


export function stripCodeIntelligenceFromSnapshot(snapshot, {
  reasonCode = 'AUTHORIZATION_REQUIRED'
} = {}) {

  if (!snapshot || typeof snapshot !== 'object') return snapshot;

  const sanitized = clone(snapshot);

  if (sanitized.context && 'codeContext' in sanitized.context) {
    sanitized.context.codeContext = null;
  }

  sanitized.sources = {
    ...(sanitized.sources || {}),
    bitbucket: {
      status: 'unavailable',
      retrievedAt: null,
      provider: 'bitbucket',
      reasonCode
    }
  };

  // Drop Bitbucket-contributed graph nodes and any edge touching them.
  if (sanitized.graph && Array.isArray(sanitized.graph.nodes)) {
    const removedNodeIds = new Set(
      sanitized.graph.nodes
        .filter(node =>
          Array.isArray(node?.sources) && node.sources.includes('bitbucket')
        )
        .map(node => node.id)
    );

    if (removedNodeIds.size > 0) {
      const nodes = sanitized.graph.nodes.filter(node => !removedNodeIds.has(node.id));
      const edges = (sanitized.graph.edges || []).filter(edge =>
        !removedNodeIds.has(edge.source) && !removedNodeIds.has(edge.target)
      );

      const countsByType = {};
      for (const node of nodes) {
        countsByType[node.type] = (countsByType[node.type] || 0) + 1;
      }

      sanitized.graph = {
        ...sanitized.graph,
        nodes,
        edges,
        statistics: {
          ...(sanitized.graph.statistics || {}),
          nodeCount: nodes.length,
          edgeCount: edges.length,
          countsByType
        }
      };
    }
  }

  const warnings = Array.isArray(sanitized.warnings) ? sanitized.warnings : [];
  if (!warnings.some(warning =>
    warning?.source === 'bitbucket' && warning?.code === 'CODE_ACCESS_REVALIDATION_REQUIRED'
  )) {
    warnings.push({
      source: 'bitbucket',
      code: 'CODE_ACCESS_REVALIDATION_REQUIRED',
      message: 'Bitbucket code evidence is hidden because the connection is not authorized.'
    });
  }
  sanitized.warnings = warnings;

  return sanitized;
}


export function sanitizeSnapshotForCodeAccess(snapshot, {
  allowed,
  reasonCode = 'AUTHORIZATION_REQUIRED'
} = {}) {
  if (allowed) return snapshot;
  return stripCodeIntelligenceFromSnapshot(snapshot, { reasonCode });
}
