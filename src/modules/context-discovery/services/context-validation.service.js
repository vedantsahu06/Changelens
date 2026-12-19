import { validateCodeContext } from '../../code-intelligence/contracts/code-context.contract.js';


export class ContextValidationService {

  validate(snapshot) {

    const errors = [];
    const warnings = [];

    const graph = snapshot.graph;

    const nodes = graph?.nodes || [];
    const edges = graph?.edges || [];

    const nodeIds = new Set();
    const edgeIds = new Set();

    // "source|target|type" for every edge, so dependency and historical
    // checks below are lookups rather than a scan of all edges each time.
    const edgeSignatures = new Set(
      edges.map(edge =>
        JSON.stringify([edge.source, edge.target, edge.type])
      )
    );

    const hasEdge = (source, target, type) =>
      edgeSignatures.has(JSON.stringify([source, target, type]));


    // 1. Validate root issue.

    const issueKey =
      snapshot.context?.jira?.issue?.key;

    if (!issueKey) {
      errors.push({
        code: 'ROOT_ISSUE_MISSING',
        message: 'Root Jira issue is missing'
      });
    }


    // 2. Validate unique entities.

    for (const node of nodes) {

      if (!node.id) {

        errors.push({
          code: 'INVALID_NODE_ID',
          message: 'Graph node has no identifier'
        });

        continue;
      }

      if (nodeIds.has(node.id)) {

        errors.push({
          code: 'DUPLICATE_NODE',
          message: `Duplicate node: ${node.id}`
        });
      }

      nodeIds.add(node.id);
    }


    // 3. Validate root graph node.

    if (
      !graph?.rootId ||
      !nodeIds.has(graph.rootId) ||
      graph.rootId !== `issue:${issueKey}`
    ) {

      errors.push({
        code: 'INVALID_GRAPH_ROOT',
        message: 'Graph root does not match Jira issue'
      });
    }


    // 4. Validate graph relationships.

    for (const edge of edges) {

      if (!edge.id || edgeIds.has(edge.id)) {

        errors.push({
          code: 'INVALID_EDGE_ID',
          message: `Missing or duplicate edge ID: ${edge.id}`
        });
      }

      edgeIds.add(edge.id);


      if (
        !nodeIds.has(edge.source) ||
        !nodeIds.has(edge.target)
      ) {

        errors.push({
          code: 'DANGLING_RELATIONSHIP',
          message: `Invalid endpoints: ${edge.id}`
        });
      }


      if (edge.source === edge.target) {

        errors.push({
          code: 'SELF_RELATIONSHIP',
          message: `Self-referencing edge: ${edge.id}`
        });
      }


      if (!edge.type) {

        errors.push({
          code: 'MISSING_RELATIONSHIP_TYPE',
          message: `Missing type: ${edge.id}`
        });
      }
    }


    // 5. Verify graph statistics.

    if (
      graph?.statistics?.nodeCount !== nodes.length
    ) {

      errors.push({
        code: 'NODE_COUNT_MISMATCH',
        message: 'Graph node statistics are inconsistent'
      });
    }

    if (
      graph?.statistics?.edgeCount !== edges.length
    ) {

      errors.push({
        code: 'EDGE_COUNT_MISMATCH',
        message: 'Graph edge statistics are inconsistent'
      });
    }


    // 6. Verify infrastructure dependencies.

    const serviceDependencies =
      snapshot.context?.jiraServiceManagement
        ?.serviceDependencies?.relationships || [];

    for (const dependency of serviceDependencies) {

      const exists = hasEdge(
        `service:${dependency.sourceServiceId}`,
        `service:${dependency.targetServiceId}`,
        'DEPENDS_ON'
      );

      if (!exists) {

        errors.push({
          code: 'SERVICE_DEPENDENCY_MISSING',
          message:
            `${dependency.sourceName} → ${dependency.targetName}`
        });
      }
    }


    // 7. Validate historical candidates.

    const historicalCandidates =
      snapshot.context?.historicalKnowledge
        ?.candidates || [];

    for (const candidate of historicalCandidates) {

      const targetId = `issue:${candidate.key}`;

      const historicalEdge = hasEdge(
        graph?.rootId,
        targetId,
        'POTENTIALLY_RELATED_HISTORICAL_ISSUE'
      );

      if (
        !nodeIds.has(targetId) ||
        !historicalEdge
      ) {

        errors.push({
          code: 'HISTORICAL_GRAPH_MISMATCH',
          message:
            `Historical candidate missing from graph: ${candidate.key}`
        });
      }
    }


    // 7b. Validate optional Bitbucket code context while keeping older
    // snapshots valid without it.
    const codeValidation = validateCodeContext(
      snapshot.context?.codeContext
    );

    if (!codeValidation.valid) {
      for (const message of codeValidation.errors) {
        errors.push({
          code: 'INVALID_CODE_CONTEXT',
          message
        });
      }
    }


    // 8. Inspect collection coverage.

    const sourceCoverage = Object.entries(
      snapshot.sources || {}
    ).map(([source, information]) => ({

      source,

      status: information?.status || 'unknown'
    }));


    for (const source of sourceCoverage) {

      if (source.status !== 'collected') {

        warnings.push({
          code: 'SOURCE_COVERAGE_LIMITATION',
          source: source.source,
          message:
            `${source.source}: ${source.status}`
        });
      }
    }


    const collectedSources = sourceCoverage.filter(
      source => source.status === 'collected'
    ).length;


    return {

      status:
        errors.length > 0
          ? 'invalid'
          : warnings.length > 0
            ? 'valid-with-limitations'
            : 'valid',

      graphIntegrity:
        errors.length === 0
          ? 'passed'
          : 'failed',

      errors,

      warnings,

      sourceCoverage,

      statistics: {

        entities: nodes.length,

        relationships: edges.length,

        uniqueEntities: nodeIds.size,

        uniqueRelationships: edgeIds.size,

        historicalCandidates:
          historicalCandidates.length,

        serviceDependencies:
          serviceDependencies.length,

        totalSources: sourceCoverage.length,

        collectedSources,

        errors: errors.length,

        warnings: warnings.length
      },

      validatedAt: new Date().toISOString()
    };
  }
}