
import {
  JiraContextAdapter
} from './adapters/jira.adapter.js';

import {
  TeamworkGraphAdapter
} from './adapters/teamwork-graph.adapter.js';

import {
  IssueGraphAdapter
} from './adapters/issue-graph.adapter.js';

import {
  ContextDiscoveryService
} from './services/context.service.js';

import {
  DependencyTraversalService
} from './services/dependency-traversal.service.js';

import {
  ConfluenceContextAdapter
} from './adapters/confluence.adapter.js';

import {
  DevelopmentContextService
} from './services/development-context.service.js';

import {
  JsmContextAdapter
} from './adapters/jsm.adapter.js';

import {
  codeContextService
} from '../code-intelligence/runtime.js';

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

    dependencyTraversalService,

    codeContextService
  });
