/**
 * Shared helpers for S3 — Knowledge Retention tests: the S2 fixture plus
 * the shared knowledge repository, permission-aware loader, combined
 * S1 + S2 + S3 workflow loader and request handler.
 */

import { runAnalysis } from '../../src/orchestrator/analysis.orchestrator.js';

import { KnowledgeRetentionRepository } from '../../src/modules/knowledge-retention/repositories/knowledge-retention.repository.js';
import { createRetainedOutcomesLoader } from '../../src/modules/knowledge-retention/services/retained-outcomes.service.js';
import { createKnowledgeWorkflowLoader } from '../../src/modules/knowledge-retention/services/workflow-loader.service.js';
import { createKnowledgeRetentionRequestHandler } from '../../src/modules/knowledge-retention/services/knowledge-request.service.js';

import { setup as setupS2, QUIET, CONTEXT } from './s2-fixture.mjs';
import { persistedSnapshot } from './s1-fixture.mjs';

export { QUIET, CONTEXT };

export const KNOWLEDGE_NOW = '2026-12-12T10:00:00.000Z';


export function pickAll(state) {

  return state?.S1
    ? {
        S1: state.S1,
        ...(state.S2 ? { S2: state.S2 } : {}),
        ...(state.S3 ? { S3: state.S3 } : {})
      }
    : null;

}


export async function setup(options = {}) {

  const h = await setupS2(options);

  // The source change itself is in Jira (needed when another change
  // checks whether the user may open it).
  if (!h.jira.state.issues['PAY-10']) {
    h.jira.state.issues['PAY-10'] = {
      id: '10010',
      key: 'PAY-10',
      summary: 'Add automatic retries for payment requests that hit gateway timeouts',
      status: 'In Progress',
      workStatus: 'in-progress'
    };
  }

  const knowledgeRepository = new KnowledgeRetentionRepository({ storage: h.storage });

  const retainedOutcomesLoader = createRetainedOutcomesLoader({
    knowledgeRepository,
    jiraClient: h.jira,
    logger: QUIET
  });

  const workflowLoader = createKnowledgeWorkflowLoader({
    loadVerification: h.loadWorkflow,
    loadRetained: retainedOutcomesLoader,
    logger: QUIET
  });

  let clock = Date.parse(KNOWLEDGE_NOW);

  const handleKnowledge = createKnowledgeRetentionRequestHandler({
    knowledgeRepository,
    jiraClient: h.jira,
    loadWorkflow: workflowLoader,
    now: () => clock,
    logger: QUIET
  });

  const retainedOutcomesProvider = ({ issueKey }) =>
    retainedOutcomesLoader({ currentIssueKey: issueKey });

  async function analysis(snapshot = persistedSnapshot()) {

    const state = await workflowLoader('PAY-10');

    return runAnalysis(snapshot, {
      modules: ['M5', 'S3'],
      workflow: pickAll(state)
    });

  }

  return {
    ...h,
    knowledgeRepository,
    retainedOutcomesLoader,
    workflowLoader,
    retainedOutcomesProvider,
    setKnowledgeClock: value => { clock = Date.parse(value); },
    callKnowledge: payload => handleKnowledge({ payload, context: CONTEXT }),
    handleKnowledge,
    analysis
  };

}
