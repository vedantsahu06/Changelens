import {
  createContextSnapshot,
  summarizeSnapshotStatus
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

/**
 * Runs one collector and turns its outcome into a uniform record:
 * `{ context, source, warnings }`. Collectors never throw out of here, so a
 * failing source degrades the snapshot instead of aborting discovery.
 *
 * @param {string} name     Snapshot source name (e.g. 'confluence').
 * @param {Function} run    Async function returning the collector record.
 * @param {object} failure  Extra fields for the failed source entry.
 */
async function settle(name, run, failure = {}) {
  try {
    return await run();
  } catch (error) {
    return {
      context: null,

      source: {
        status: 'failed',
        ...failure.source?.(error)
      },

      warnings: [{
        source: name,
        code: failure.code || 'COLLECTION_FAILED',
        message: error.message
      }]
    };
  }
}

export class ContextDiscoveryService {

constructor({
  jiraAdapter,
  teamworkGraphAdapter,
  issueGraphAdapter,
  dependencyTraversalService,
  confluenceAdapter,
  developmentContextService,
  jsmAdapter,
  historicalKnowledgeService,
  codeContextService = null,
  validationService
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

  // Stateless helpers are created once per service instance instead of
  // once per discovery call.
  this.historicalKnowledgeService =
    historicalKnowledgeService ||
    new HistoricalKnowledgeService({
      historicalSearchAdapter:
        new HistoricalSearchAdapter()
    });

  this.codeContextService = codeContextService;

  this.validationService =
    validationService || new ContextValidationService();
}


  /**
   * Collects every context source for an issue and returns the snapshot.
   *
   * Sources are gathered in three dependency-ordered waves. Sources inside a
   * wave are independent, so they run concurrently:
   *
   *   1. Teamwork Graph, issue graph, dependency traversal, Confluence
   *   2. Development context (needs 1) and JSM incidents (needs traversal
   *      and the Confluence pages, whose postmortems name incidents)
   *   3. Historical knowledge (needs JSM services and incidents)
   *
   * Results are applied to the snapshot in a fixed order, so warnings and
   * sources come out in the same order regardless of which call finishes
   * first.
   */
  async discover(issueKey, cloudId, options = {}) {
    if (!issueKey || typeof issueKey !== 'string') {
      throw new Error('A valid Jira issue key is required.');
    }

    const identity = options?.identity || null;
    const userAssociations = Array.isArray(options?.userAssociations)
      ? options.userAssociations
      : [];

    const jiraContext =
      await this.jiraAdapter.collect(issueKey);

    const snapshot = createContextSnapshot({
      issueKey,
      jiraContext
    });

    const apply = (name, result) => {
      snapshot.context[name] = result.context;
      snapshot.sources[name] = result.source;
      snapshot.warnings.push(...(result.warnings || []));
    };

    // Wave 1: independent sources.

    const [
      teamworkGraph,
      issueGraph,
      dependencyTraversal,
      confluence
    ] = await Promise.all([
      settle('teamworkGraph', () =>
        this.collectTeamworkGraph(jiraContext)
      ),

      settle('issueGraph', () =>
        this.collectIssueGraph(jiraContext, cloudId)
      ),

      settle('dependencyTraversal', () =>
        this.collectDependencyTraversal(jiraContext)
      ),

      settle('confluence', () =>
        this.collectConfluence(jiraContext)
      )
    ]);

    apply('teamworkGraph', teamworkGraph);
    apply('issueGraph', issueGraph);
    apply('dependencyTraversal', dependencyTraversal);
    apply('confluence', confluence);

    // Wave 2: sources that build on the issue graph and traversal.

    const [
      developmentContext,
      jiraServiceManagement
    ] = await Promise.all([
      settle('developmentContext', () =>
        this.collectDevelopmentContext({
          jiraContext,
          issueGraph: snapshot.context.issueGraph,
          traversal: snapshot.context.dependencyTraversal,
          cloudId
        })
      ),

      settle('jiraServiceManagement', () =>
        this.collectOperationalContext({
          jiraContext,
          traversal: snapshot.context.dependencyTraversal,
          documents: snapshot.context.confluence?.documents || []
        })
      )
    ]);

    apply('developmentContext', developmentContext);
    apply('jiraServiceManagement', jiraServiceManagement);

    // Wave 3: historical knowledge uses the operational context.

    const historicalKnowledge = await settle(
      'historicalKnowledge',
      () => this.collectHistoricalKnowledge(snapshot),
      {
        code: 'HISTORICAL_DISCOVERY_FAILED',
        source: error => ({ error: error.message })
      }
    );

    // Historical discovery historically left the context untouched on
    // failure; keep that behaviour.
    if (historicalKnowledge.context !== null) {
      snapshot.context.historicalKnowledge =
        historicalKnowledge.context;
    }

    snapshot.sources.historicalKnowledge =
      historicalKnowledge.source;

    snapshot.warnings.push(...historicalKnowledge.warnings);

    // Wave 4: Bitbucket Code Intelligence. Historical knowledge is already
    // settled so bounded historical PR comparison can use the candidate set.
    // The collector never throws into M0; all failures become partial or
    // unavailable source results with safe reason codes.
    const codeContext = await settle(
      'bitbucket',
      () => this.collectCodeContext(snapshot, { identity, userAssociations }),
      {
        code: 'BITBUCKET_COLLECTION_FAILED',
        source: error => ({
          status: 'failed',
          provider: 'bitbucket',
          reasonCode: error?.code || 'COLLECTION_FAILED'
        })
      }
    );

    snapshot.context.codeContext = codeContext.context;
    snapshot.sources.bitbucket = codeContext.source;
    snapshot.warnings.push(...codeContext.warnings);

    snapshot.graph = buildContextGraph(snapshot);

    // Validate the completed context snapshot.

    snapshot.validation =
      this.validationService.validate(snapshot);

    // The snapshot was created as 'partial'; now that every source has
    // reported, record whether it really is complete.
    snapshot.status = summarizeSnapshotStatus(snapshot);

    return snapshot;
  }


  async collectTeamworkGraph(jiraContext) {
    const graphContext =
      await this.teamworkGraphAdapter.collect(jiraContext);

    const source = {
      status: graphContext.status,
      retrievedAt: graphContext.retrievedAt
    };

    const warnings = [];

    if (graphContext.status === 'unavailable') {
      warnings.push({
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
        source.status = 'partial';

        warnings.push({
          source: 'teamworkGraph',
          code: 'PARTIAL_COLLECTION',
          message: 'Additional graph results are available.'
        });
      }
    }

    return { context: graphContext, source, warnings };
  }


  async collectIssueGraph(jiraContext, cloudId) {
    if (!cloudId || !jiraContext.issue.id) {
      return {
        context: null,
        source: { status: 'unavailable' },
        warnings: [{
          source: 'issueGraph',
          code: 'MISSING_IDENTIFIER',
          message: 'Cloud ID or Jira issue ID unavailable.'
        }]
      };
    }

    const issueAri =
      `ari:cloud:jira:${cloudId}:issue/${jiraContext.issue.id}`;

    const issueGraph =
      await this.issueGraphAdapter.collect(issueAri);

    const results = Object.values(
      issueGraph.relationships
    );

    const failed = results.filter(
      result => result.status === 'failed'
    );

    const incomplete = results.some(
      result => !result.complete
    );

    const warnings = [];

    for (const [name, result] of Object.entries(
      issueGraph.relationships
    )) {
      if (result.status === 'failed') {
        warnings.push({
          source: `issueGraph.${name}`,
          code: 'COLLECTION_FAILED',
          message: result.error
        });
      } else if (!result.complete) {
        warnings.push({
          source: `issueGraph.${name}`,
          code: 'PARTIAL_COLLECTION',
          message: 'Additional results are available.'
        });
      }
    }

    return {
      context: issueGraph,

      source: {
        status:
          failed.length === results.length
            ? 'failed'
            : incomplete
              ? 'partial'
              : 'collected',

        retrievedAt: issueGraph.retrievedAt
      },

      warnings
    };
  }


  async collectDependencyTraversal(jiraContext) {
    const traversal =
      await this.dependencyTraversalService.traverse(
        jiraContext,
        {
          maxDepth: 2,
          maxIssues: 20,
          concurrency: 4
        }
      );

    const warnings = [...traversal.warnings];

    if (traversal.statistics.truncated) {
      warnings.push({
        source: 'dependencyTraversal',
        code: 'TRAVERSAL_LIMIT_REACHED',
        message:
          'Additional relationships exist outside the configured traversal limits.'
      });
    }

    return {
      context: traversal,

      source: {
        status: traversal.status,
        retrievedAt: traversal.retrievedAt
      },

      warnings
    };
  }


  async collectConfluence(jiraContext) {
    const confluenceContext =
      await this.confluenceAdapter.collect(
        jiraContext
      );

    // A bounded search (more matches than pages read) is reported as
    // search coverage by the adapter, not as a collection warning.
    const warnings = [
      ...(confluenceContext.warnings || [])
    ];

    return {
      context: confluenceContext,

      source: {
        status: confluenceContext.status,

        retrievedAt:
          confluenceContext.retrievedAt ?? null
      },

      warnings
    };
  }


  async collectDevelopmentContext({
    jiraContext,
    issueGraph,
    traversal,
    cloudId
  }) {
    const developmentContext =
      await this.developmentContextService.collect({
        jiraContext,
        issueGraph,
        traversal,
        cloudId,

        maxIssues: 10,
        concurrency: 3
      });

    return {
      context: developmentContext,

      source: {
        status: developmentContext.status,
        retrievedAt: developmentContext.retrievedAt
      },

      warnings: developmentContext.warnings
    };
  }


  // Operational incident discovery.

  async collectOperationalContext({
    jiraContext,
    traversal,
    documents = []
  }) {
    const operationalContext =
      await this.jsmAdapter.collect({
        jiraContext,
        traversal,
        documents
      });

    return {
      context: operationalContext,

      source: {
        status: operationalContext.status,

        retrievedAt:
          operationalContext.retrievedAt,

        collectionMethod: 'jira-rest'
      },

      warnings: operationalContext.warnings
    };
  }


  // Bitbucket Code Intelligence discovery (optional M0 subsystem).

  async collectCodeContext(snapshot, { identity, userAssociations = [] }) {
    if (!this.codeContextService) {
      return {
        context: null,
        source: {
          status: 'not_integrated',
          retrievedAt: null,
          provider: 'bitbucket',
          reasonCode: 'NOT_CONFIGURED'
        },
        warnings: []
      };
    }

    return this.codeContextService.collect({
      issueKey: snapshot.issueKey,
      jiraContext: snapshot.context.jira,
      developmentContext: snapshot.context.developmentContext,
      historicalKnowledge: snapshot.context.historicalKnowledge,
      identity,
      userAssociations
    });
  }


  // Historical knowledge discovery.

  async collectHistoricalKnowledge(snapshot) {
    const historicalKnowledge =
      await this.historicalKnowledgeService.discover(
        snapshot
      );

    return {
      context: historicalKnowledge,

      source: {
        status: historicalKnowledge.status,

        collectedAt: new Date().toISOString(),

        collectionMethod:
          'jira-enhanced-jql-search'
      },

      warnings: (historicalKnowledge.warnings || []).map(
        message => ({
          source: 'historicalKnowledge',
          code: 'HISTORICAL_SEARCH_PARTIAL',
          message
        })
      )
    };
  }
}
