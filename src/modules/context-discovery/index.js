
import {
  JiraContextAdapter
} from './adapters/jira.adapter';

import {
  TeamworkGraphAdapter
} from './adapters/teamwork-graph.adapter';

import {
  IssueGraphAdapter
} from './adapters/issue-graph.adapter';

import {
  ContextDiscoveryService
} from './services/context.service';

import {
  DependencyTraversalService
} from './services/dependency-traversal.service';

import {
  ConfluenceContextAdapter
} from './adapters/confluence.adapter';

const jiraAdapter = new JiraContextAdapter();

const dependencyTraversalService =
  new DependencyTraversalService({
    jiraAdapter
  });

export const contextDiscoveryService =
  new ContextDiscoveryService({
    jiraAdapter,

    teamworkGraphAdapter:
      new TeamworkGraphAdapter(),

    confluenceAdapter: 
        new ConfluenceContextAdapter(),

    issueGraphAdapter:
      new IssueGraphAdapter(),

    dependencyTraversalService
  });
