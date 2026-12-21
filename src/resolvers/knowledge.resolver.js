import {
  createKnowledgeRetentionRequestHandler
} from '../modules/knowledge-retention/services/knowledge-request.service';

import {
  knowledgeRepository,
  jiraClient,
  workflowLoader
} from '../modules/knowledge-retention/runtime';


// S3 — Knowledge Retention.
//
// Retained outcomes are stored once per source issue in Forge KVS, shared
// by the team on this site. Only S2-verified outcomes that a person signs
// off are written. Reading for another change is filtered as the current
// user through Jira (see retained-outcomes.service.js). The retained state
// is returned by analyzeReleaseConfidence (`knowledge`).

const handleKnowledgeRetentionRequest = createKnowledgeRetentionRequestHandler({
  knowledgeRepository,
  jiraClient,
  loadWorkflow: workflowLoader
});


export function registerKnowledgeResolvers(resolver) {

  // Frontend usage:
  //   invoke('manageKnowledgeRetention', { operation, ...arguments })
  // Operations: retain, withdraw (see knowledge-request.service).

  resolver.define(
    'manageKnowledgeRetention',
    handleKnowledgeRetentionRequest
  );

}
