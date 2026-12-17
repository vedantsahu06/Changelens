// M3 — Change Governance.
//
// Pure, Forge-independent parts are exported here. The Jira adapter and
// the request handler are imported directly by the resolver (the request
// handler imports the orchestrator, which imports this index).

export {
  analyzeGovernance
} from './governance.analyzer.js';

export {
  evaluatePolicies
} from './services/policy-engine.service.js';

export {
  normalizePolicy,
  validatePolicyUpdate
} from './services/policy.service.js';

export {
  generateObligations,
  obligationIdFor,
  isValidObligationId
} from './services/obligation.service.js';

export {
  reconcileObligations
} from './services/reconcile.service.js';

export {
  canTransition,
  evidenceCoverage,
  settleStatus,
  isIndependent,
  availableActions
} from './services/lifecycle.service.js';

export {
  buildGovernanceResult,
  summarizeObligations
} from './services/governance-result.service.js';

export {
  createGovernanceService,
  GovernanceError
} from './services/governance.service.js';

export {
  GovernanceRepository,
  GovernanceConflictError
} from './repositories/governance.repository.js';

export {
  STATUS,
  RULES,
  EVIDENCE_TYPES,
  EVIDENCE_STATUS,
  ACKNOWLEDGEMENT_TYPES,
  DEFAULT_POLICY,
  GOVERNANCE_SCHEMA_VERSION,
  GOVERNANCE_RULE_SET
} from './config/governance.config.js';
