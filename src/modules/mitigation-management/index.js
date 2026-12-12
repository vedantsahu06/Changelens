/**
 * S1 — Mitigation Management public interface.
 *
 * S1 keeps the mitigation plan an engineer approved (from M4's draft),
 * turns approved actions into tracked Jira work and tracks that work
 * until it is done and ready for verification (S2). See
 * docs/modules/S1-mitigation-management.md.
 */

export {
  analyzeMitigationManagement,
  MITIGATION_MODULE_ID
} from './services/mitigation.service.js';

export {
  createMitigationWorkflowLoader,
  buildTracking
} from './services/workflow-loader.service.js';

export {
  MitigationPlanRepository
} from './repositories/plan.repository.js';

export {
  MITIGATION_VERSION,
  PLAN_STAGES,
  ITEM_STATUS
} from './config/mitigation.config.js';

// The request handler (services/mitigation-request.service.js) and the
// Jira client (services/jira-work.service.js, which imports @forge/api)
// are imported directly by the resolver and the Rovo actions.
