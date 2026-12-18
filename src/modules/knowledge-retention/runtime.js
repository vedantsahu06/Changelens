/**
 * Forge runtime instances for S3 — Knowledge Retention.
 *
 * `workflowLoader` is the one loader every analysis request uses: approved
 * plan (S1) + verification (S2) + retained knowledge (S3), so M4, M5, S1,
 * S2 and S3 all see the same state.
 *
 * `retainedOutcomesProvider` lets the M2 request handler read retained
 * verified outcomes from the permission-aware store for its analyses.
 */

import { kvs } from '@forge/kvs';

import {
  jiraClient
} from '../mitigation-management/runtime.js';

import {
  workflowLoader as verificationWorkflowLoader
} from '../verification/runtime.js';

import { KnowledgeRetentionRepository } from './repositories/knowledge-retention.repository.js';

import { createRetainedOutcomesLoader } from './services/retained-outcomes.service.js';

import { createKnowledgeWorkflowLoader } from './services/workflow-loader.service.js';


export const knowledgeRepository = new KnowledgeRetentionRepository({ storage: kvs });

export const retainedOutcomesLoader = createRetainedOutcomesLoader({
  knowledgeRepository,
  jiraClient
});

export function retainedOutcomesProvider({ issueKey }) {

  return retainedOutcomesLoader({ currentIssueKey: issueKey });

}

export const workflowLoader = createKnowledgeWorkflowLoader({
  loadVerification: verificationWorkflowLoader,
  loadRetained: retainedOutcomesLoader
});

export { jiraClient };
