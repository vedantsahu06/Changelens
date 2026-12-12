/**
 * M4 — Remediation Intelligence public interface.
 *
 * Other parts of ChangeLens (the orchestrator, resolvers, Rovo actions,
 * tests and downstream modules such as M5 and S1) must import from here
 * rather than from individual services.
 */

export {
  analyzeRemediation,
  REMEDIATION_MODULE_ID
} from './services/remediation.service.js';

export {
  REMEDIATION_VERSION,
  REMEDIATION_RULE_SET,
  SAFEGUARD_PLAYBOOK
} from './config/remediation.config.js';

// The request handler (services/remediation-request.service.js) is not
// re-exported here: it uses the orchestrator, which imports this file, and
// re-exporting it would create a circular import.
