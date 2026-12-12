/**
 * S2 — Verification Engine public interface.
 *
 * S2 decides whether each finished action of the approved mitigation plan
 * actually met its definition of done, with proof. Only verified work
 * counts as mitigating its risk in M4 and M5; failed verification sends
 * the action back to the plan. See docs/modules/S2-verification-engine.md.
 */

export {
  analyzeVerification,
  VERIFICATION_MODULE_ID,
  VERIFICATION_STAGES
} from './services/verification.service.js';

export {
  createVerificationWorkflowLoader,
  withVerification
} from './services/workflow-loader.service.js';

export {
  deriveVerification,
  criteriaFingerprint,
  isNonFixResolution
} from './services/verification-model.service.js';

export {
  VerificationRepository
} from './repositories/verification.repository.js';

export {
  VERIFICATION_VERSION,
  VERIFICATION_STATES
} from './config/verification.config.js';

// The request handler (services/verification-request.service.js) and the
// Confluence client (services/confluence-proof.client.js, which imports
// @forge/api) are imported directly by the resolver.
