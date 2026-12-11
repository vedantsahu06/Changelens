
import {
  createContextSnapshot
} from '../models/context-snapshot.js';
import { buildContextGraph } from '../graph/graph-builder.js';

import {
  HistoricalSearchAdapter
} from '../adapters/historical-search.adapter.js';

import {
  HistoricalKnowledgeService
} from './historical-knowledge.service.js';

import {
  ContextValidationService
} from './context-validation.service.js';

export class ContextDiscoveryService {

constructor({
  jiraAdapter,
  teamworkGraphAdapter,
  issueGraphAdapter,
  dependencyTraversalService,
  confluenceAdapter,
  developmentContextService,
  jsmAdapter
}) {
  this.jiraAdapter = jiraAdapter;

  this.teamworkGraphAdapter =
    teamworkGraphAdapter;

  this.issueGraphAdapter =
    issueGraphAdapter;

  this.dependencyTraversalService =
    dependencyTraversalService;

  this.confluenceAdapter =
    confluenceAdapter;

  this.developmentContextService =
    developmentContextService;

  this.jsmAdapter = jsmAdapter;
}


  async discover(issueKey, cloudId) {
    if (!issueKey || typeof issueKey !== 'string') {
      throw new Error('A valid Jira issue key is required.');
    }

    const jiraContext =
      await this.jiraAdapter.collect(issueKey);

    const snapshot = createContextSnapshot({
      issueKey,
      jiraContext
    });

    try {
      const graphContext =
        await this.teamworkGraphAdapter.collect(jiraContext);

      snapshot.context.teamworkGraph = graphContext;

      snapshot.sources.teamworkGraph = {
        status: graphContext.status,
        retrievedAt: graphContext.retrievedAt
      };

      if (graphContext.status === 'unavailable') {
        snapshot.warnings.push({
          source: 'teamworkGraph',
          code: 'SOURCE_UNAVAILABLE',
          message: graphContext.reason
        });
      }

      if (graphContext.status === 'collected') {
        const coverage = graphContext.coverage;

        if (
          !coverage.assignedWorkComplete ||
          !coverage.teamsComplete
        ) {
          snapshot.sources.teamworkGraph.status = 'partial';

          snapshot.warnings.push({
            source: 'teamworkGraph',
            code: 'PARTIAL_COLLECTION',
            message: 'Additional graph results are available.'
          });
        }
      }

    } catch (error) {
      snapshot.sources.teamworkGraph = {
        status: 'failed'
      };

      snapshot.context.teamworkGraph = null;

      snapshot.warnings.push({
        source: 'teamworkGraph',
        code: 'COLLECTION_FAILED',
        message: error.message
      });
    }


if (cloudId && jiraContext.issue.id) {
  const issueAri =
    `ari:cloud:jira:${cloudId}:issue/${jiraContext.issue.id}`;

  try {
    const issueGraph =
      await this.issueGraphAdapter.collect(issueAri);

    snapshot.context.issueGraph = issueGraph;

    const results = Object.values(
      issueGraph.relationships
    );

    const failed = results.filter(
      result => result.status === 'failed'
    );

    const incomplete = results.some(
      result => !result.complete
    );

    snapshot.sources.issueGraph = {
      status:
        failed.length === results.length
          ? 'failed'
          : incomplete
            ? 'partial'
            : 'collected',

      retrievedAt: issueGraph.retrievedAt
    };

    for (const [name, result] of Object.entries(
      issueGraph.relationships
    )) {
      if (result.status === 'failed') {
        snapshot.warnings.push({
          source: `issueGraph.${name}`,
          code: 'COLLECTION_FAILED',
          message: result.error
        });
      } else if (!result.complete) {
        snapshot.warnings.push({
          source: `issueGraph.${name}`,
          code: 'PARTIAL_COLLECTION',
          message: 'Additional results are available.'
        });
      }
    }

  } catch (error) {
    snapshot.context.issueGraph = null;

    snapshot.sources.issueGraph = {
      status: 'failed'
    };

    snapshot.warnings.push({
      source: 'issueGraph',
      code: 'COLLECTION_FAILED',
      message: error.message
    });
  }

} else {
  snapshot.context.issueGraph = null;

  snapshot.sources.issueGraph = {
    status: 'unavailable'
  };

  snapshot.warnings.push({
    source: 'issueGraph',
    code: 'MISSING_IDENTIFIER',
    message: 'Cloud ID or Jira issue ID unavailable.'
  });
}


try {
  const traversal =
    await this.dependencyTraversalService.traverse(
      jiraContext,
      {
        maxDepth: 2,
        maxIssues: 20,
        concurrency: 4
      }
    );

  snapshot.context.dependencyTraversal = traversal;

  snapshot.sources.dependencyTraversal = {
    status: traversal.status,
    retrievedAt: traversal.retrievedAt
  };

  snapshot.warnings.push(...traversal.warnings);

  if (traversal.statistics.truncated) {
    snapshot.warnings.push({
      source: 'dependencyTraversal',
      code: 'TRAVERSAL_LIMIT_REACHED',
      message:
        'Additional relationships exist outside the configured traversal limits.'
    });
  }

} catch (error) {
  snapshot.context.dependencyTraversal = null;

  snapshot.sources.dependencyTraversal = {
    status: 'failed'
  };

  snapshot.warnings.push({
    source: 'dependencyTraversal',
    code: 'COLLECTION_FAILED',
    message: error.message
  });
}


try {
  const confluenceContext =
    await this.confluenceAdapter.collect(
      jiraContext
    );

  snapshot.context.confluence =
    confluenceContext;

  snapshot.sources.confluence = {
    status: confluenceContext.status,

    retrievedAt:
      confluenceContext.retrievedAt ?? null
  };

  snapshot.warnings.push(
    ...(confluenceContext.warnings || [])
  );

  if (confluenceContext.search?.truncated) {
    snapshot.warnings.push({
      source: 'confluence',
      code: 'PARTIAL_COLLECTION',
      message: 'Additional search results are available.'
    });
  }

} catch (error) {
  snapshot.context.confluence = null;

  snapshot.sources.confluence = {
    status: 'failed'
  };

  snapshot.warnings.push({
    source: 'confluence',
    code: 'COLLECTION_FAILED',
    message: error.message
  });
}


try {
  const developmentContext =
    await this.developmentContextService.collect({
      jiraContext,

      issueGraph:
        snapshot.context.issueGraph,

      traversal:
        snapshot.context.dependencyTraversal,

      cloudId,

      maxIssues: 10,
      concurrency: 3
    });

  snapshot.context.developmentContext =
    developmentContext;

  snapshot.sources.developmentContext = {
    status: developmentContext.status,
    retrievedAt: developmentContext.retrievedAt
  };

  snapshot.warnings.push(
    ...developmentContext.warnings
  );

} catch (error) {
  snapshot.context.developmentContext = null;

  snapshot.sources.developmentContext = {
    status: 'failed'
  };

  snapshot.warnings.push({
    source: 'developmentContext',
    code: 'COLLECTION_FAILED',
    message: error.message
  });
}
    // Operational incident discovery

try {
  const operationalContext =
    await this.jsmAdapter.collect({
      jiraContext,

      traversal:
        snapshot.context.dependencyTraversal,

      projectKey: 'CLOPS'
    });

  snapshot.context.jiraServiceManagement =
    operationalContext;

  snapshot.sources.jiraServiceManagement = {
    status: operationalContext.status,

    retrievedAt:
      operationalContext.retrievedAt,

    collectionMethod: 'jira-rest'
  };

  snapshot.warnings.push(
    ...operationalContext.warnings
  );

} catch (error) {
  snapshot.context.jiraServiceManagement =
    null;

  snapshot.sources.jiraServiceManagement = {
    status: 'failed'
  };

  snapshot.warnings.push({
    source: 'jiraServiceManagement',
    code: 'COLLECTION_FAILED',
    message: error.message
  });
}

// Historical knowledge discovery.

try {

  const historicalKnowledgeService =
    new HistoricalKnowledgeService({

      historicalSearchAdapter:
        new HistoricalSearchAdapter()

    });


  const historicalKnowledge =
    await historicalKnowledgeService.discover(
      snapshot
    );


  snapshot.context.historicalKnowledge =
    historicalKnowledge;




  snapshot.sources.historicalKnowledge = {

    status: historicalKnowledge.status,

    collectedAt: new Date().toISOString(),

    collectionMethod:
      'jira-enhanced-jql-search'
  };


  for (
    const message of
    historicalKnowledge.warnings || []
  ) {

    snapshot.warnings.push({

      source: 'historicalKnowledge',

      code: 'HISTORICAL_SEARCH_PARTIAL',

      message
    });

  }

} catch (error) {

  snapshot.sources.historicalKnowledge = {

    status: 'failed',

    error: error.message
  };


  snapshot.warnings.push({

    source: 'historicalKnowledge',

    code: 'HISTORICAL_DISCOVERY_FAILED',

    message: error.message
  });

}

snapshot.graph = buildContextGraph(snapshot);


// Validate the completed context snapshot.

const validationService =
  new ContextValidationService();

snapshot.validation =
  validationService.validate(snapshot);





return snapshot;
  }
} 
