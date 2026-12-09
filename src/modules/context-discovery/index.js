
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

import {
  DevelopmentContextService
} from './services/development-context.service';

import {
  JsmContextAdapter
} from './adapters/jsm.adapter';

const jiraAdapter = new JiraContextAdapter();

const issueGraphAdapter = new IssueGraphAdapter();

const developmentContextService =
  new DevelopmentContextService({
    issueGraphAdapter
  });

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

    jsmAdapter: 
        new JsmContextAdapter(),

   issueGraphAdapter,

    developmentContextService,

    dependencyTraversalService
  });
