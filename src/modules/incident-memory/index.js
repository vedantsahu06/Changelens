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
  IncidentMemoryInputError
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
