/**
 * M5 — Release Confidence public interface.
 *
 * Other parts of ChangeLens (the orchestrator, resolvers, Rovo actions,
 * tests and the S1-S3 workflow modules) import from here rather than from
 * individual services.
 */

export {
  analyzeReleaseConfidence,
  RELEASE_CONFIDENCE_MODULE_ID
} from './services/release-confidence.service.js';

export {
  RELEASE_CONFIDENCE_VERSION,
  RELEASE_CONFIDENCE_RULE_SET,
  DIMENSIONS,
  VERDICTS
} from './config/release-confidence.config.js';

export {
  compareAssessments,
  compactAssessment
} from './services/reassessment.service.js';

// The request handler (services/release-confidence-request.service.js) is
// not re-exported here: it uses the orchestrator, which imports this file,
// and re-exporting it would create a circular import.
