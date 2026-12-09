
import {
  createContextSnapshot
} from '../models/context-snapshot';
import { buildContextGraph } from '../graph/graph-builder';

export class ContextDiscoveryService {
  constructor({ jiraAdapter, teamworkGraphAdapter }) {
    this.jiraAdapter = jiraAdapter;
    this.teamworkGraphAdapter = teamworkGraphAdapter;
  }

  async discover(issueKey) {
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

    snapshot.graph = buildContextGraph(snapshot);

    return snapshot;
  }
} 
