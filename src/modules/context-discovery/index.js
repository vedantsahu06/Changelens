
import { JiraContextAdapter } from './adapters/jira.adapter';

import {
  TeamworkGraphAdapter
} from './adapters/teamwork-graph.adapter';

import {
  IssueGraphAdapter
} from './adapters/issue-graph.adapter';

import {
  ContextDiscoveryService
} from './services/context.service';

export const contextDiscoveryService =
  new ContextDiscoveryService({
    jiraAdapter: new JiraContextAdapter(),
    teamworkGraphAdapter: new TeamworkGraphAdapter(),
    issueGraphAdapter: new IssueGraphAdapter()
  });
