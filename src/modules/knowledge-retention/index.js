/**
 * S3 — Knowledge Retention public interface.
 *
 * S3 keeps verified mitigation outcomes and post-release lessons for
 * future changes. Only outcomes verified by S2 (with proof) and signed off
 * by a person are retained; shared reads are filtered as the current user
 * through Jira. See docs/modules/S3-knowledge-retention.md.
 */

export {
  analyzeKnowledgeRetention,
  KNOWLEDGE_RETENTION_MODULE_ID
} from './services/knowledge-retention.service.js';

export {
  createKnowledgeWorkflowLoader
} from './services/workflow-loader.service.js';

export {
  createRetainedOutcomesLoader
} from './services/retained-outcomes.service.js';

export {
  KnowledgeRetentionRepository
} from './repositories/knowledge-retention.repository.js';

export {
  knowledgeOutcomeId,
  knowledgeEvidenceId,
  activeEntries
} from './services/knowledge-model.service.js';

export {
  KNOWLEDGE_RETENTION_VERSION,
  RETENTION_STAGES,
  RETENTION_STATES,
  RETENTION_POLICY,
  LIMITS as KNOWLEDGE_RETENTION_LIMITS
} from './config/knowledge-retention.config.js';

// The request handler (services/knowledge-request.service.js) and the
// runtime (runtime.js, which imports @forge/kvs) are imported directly
// by the resolver and the Rovo actions.
