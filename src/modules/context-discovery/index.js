
import { JiraContextAdapter } from './adapters/jira.adapter';
import { ContextDiscoveryService } from './services/context.service';
import {
  TeamworkGraphAdapter
} from './adapters/teamwork-graph.adapter';

const jiraAdapter = new JiraContextAdapter();

export const contextDiscoveryService =
  new ContextDiscoveryService({
    jiraAdapter: new JiraContextAdapter(),
    teamworkGraphAdapter: new TeamworkGraphAdapter()
  });

  
