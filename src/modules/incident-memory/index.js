/**
 * M2 — Incident Memory public interface.
 *
 * Other parts of ChangeLens (resolvers, a future orchestrator, Rovo
 * actions or downstream modules such as M3 and M4) should import from
 * this file rather than from individual services.
 */

export {
  analyzeIncidentMemory,
  INCIDENT_MEMORY_MODULE_ID
} from './services/incident-memory.service.js';

export {
  IncidentMemoryInputError,
  isValidSnapshotId
} from './services/input-validation.service.js';

export {
  createIncidentMemoryRequestHandler
} from './services/incident-memory-request.service.js';

export {
  INCIDENT_MEMORY_VERSION
} from './config/incident-memory.config.js';

export {
  ResolutionKnowledgeRepository
} from './repositories/resolution-knowledge.repository.js';

// Failure-mechanism vocabulary, shared with M4 (Remediation Intelligence)
// so both modules name mechanisms the same way.
export {
  detectMechanisms,
  getMechanismLabel
} from './services/text-analysis.service.js';
