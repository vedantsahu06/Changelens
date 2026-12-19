/**
 * Configuration for M5 — Release Confidence.
 *
 * M5 turns the consolidated results of M1 (Blast Radius), M2 (Incident
 * Memory), M4 (Remediation Intelligence) and, when available, M3 (Change
 * Governance) into an explainable release-readiness verdict. Every number
 * it reports comes from the rules below, so the verdict and the score can
 * always be traced back to visible weights.
 *
 * The readiness score is a weighted completion measure of the release
 * conditions. It ranks how much of the known work is done; it is NOT a
 * probability that the release will succeed. Blockers decide the verdict
 * regardless of the score, and evidence that could not be checked is
 * never counted as passed.
 */

export const RELEASE_CONFIDENCE_VERSION = '1.0.0';

export const RELEASE_CONFIDENCE_RULE_SET = 'm5-deterministic-v1';


/**
 * Readiness dimensions and their weights (percent, summing to 100). The
 * split follows the product blueprint: impact mitigation 30%, historical
 * risk mitigation 25%, validation completion 25%, dependency readiness
 * 20%. Weights are configurable; they are not calibrated probabilities.
 */
export const DIMENSIONS = Object.freeze({
  impact: {
    label: 'Impact mitigation',
    weight: 30,
    description: 'Affected services, documents, open related bugs and blast radius evidence.'
  },
  historical: {
    label: 'Historical risk',
    weight: 25,
    description: 'Past failures, recurring patterns, fixes that did not hold and postmortem lessons.'
  },
  validation: {
    label: 'Validation',
    weight: 25,
    description: 'Prevention checks from history and governance obligations (reviews, approvals, documents).'
  },
  dependency: {
    label: 'Dependencies',
    weight: 20,
    description: 'Work that must finish first and work that is waiting on this change.'
  }
});


/**
 * M4 risk category -> readiness dimension.
 */
export const CATEGORY_DIMENSION = Object.freeze({
  blocker: 'dependency',
  dependent: 'dependency',
  downstream: 'dependency',
  service: 'impact',
  documentation: 'impact',
  'open-related-bug': 'impact',
  'recurring-failure': 'historical',
  'historical-failure': 'historical',
  'fix-regression': 'historical',
  postmortem: 'historical',
  'similar-history': 'historical',
  'unverified-safeguard': 'validation',
  governance: 'validation',
  'code-risk': 'impact'
});


/**
 * Severity weights for the score. "unknown" weighs more than "low": an
 * unverified area must pull the score down, never up.
 */
export const SEVERITY_WEIGHT = Object.freeze({
  critical: 100,
  high: 75,
  medium: 45,
  unknown: 40,
  low: 20,
  informational: 5
});


export const SEVERITY_ORDER = Object.freeze([
  'critical',
  'high',
  'medium',
  'unknown',
  'low',
  'informational'
]);


/**
 * Completion credit of a condition, by its progress.
 *
 *   addressed    completed connected work covers it (still to be confirmed)
 *   in-progress  connected work is planned or under way
 *   open         only proposed actions exist
 *   unverified   the evidence could not be checked (never counted as passed)
 */
export const PROGRESS_CREDIT = Object.freeze({
  passed: 1,
  addressed: 1,
  'in-progress': 0.25,
  open: 0,
  unverified: 0
});


/**
 * Release gates, from most to least serious.
 *
 *   blocker   must be cleared before release (an open must-do action)
 *   warning   should be cleared before release
 *   unknown   could not be verified; missing evidence is not safety
 *   advisory  low risk, or only rollout / follow-up work remains
 *   passed    nothing left to do (connected work done or check satisfied)
 */
export const GATES = Object.freeze([
  'blocker',
  'warning',
  'unknown',
  'advisory',
  'passed'
]);


export const GATE_LABELS = Object.freeze({
  blocker: 'Blocks release',
  warning: 'Should be cleared before release',
  unknown: 'Not verified',
  advisory: 'Advisory',
  passed: 'Passed'
});


/**
 * Verdicts. The release decision always stays with an authorised human;
 * the best M5 can say is "ready for human approval".
 */
export const VERDICTS = Object.freeze({
  blocked: {
    label: 'Blocked',
    description: 'At least one condition must be cleared before this change can be released.'
  },
  conditional: {
    label: 'Conditional',
    description: 'No blockers remain, but open conditions should be cleared before release.'
  },
  unknown: {
    label: 'Not enough evidence',
    description: 'Nothing known blocks release, but some areas could not be verified.'
  },
  ready: {
    label: 'Ready for human approval',
    description: 'Every known condition is cleared. An authorised engineer makes the release decision.'
  },
  invalid: {
    label: 'Cannot assess',
    description: 'The engineering context failed validation, so readiness cannot be assessed.'
  }
});


/**
 * Status values that mean an M3 finding or obligation is satisfied (the
 * same list M4 uses) and values that mean M3 could not check it.
 */
export const GOVERNANCE_SATISFIED = Object.freeze(new Set([
  'satisfied',
  'complete',
  'completed',
  'done',
  'passed',
  'met',
  'approved',
  'not-required',
  'not_applicable',
  'not-applicable'
]));

export const GOVERNANCE_UNVERIFIED = Object.freeze(new Set([
  'unknown',
  'unverified',
  'inaccessible',
  'unavailable',
  'not-checked',
  'not_checked'
]));


export const LIMITS = Object.freeze({
  maxFindings: 40,
  maxConditionsStored: 80,
  maxNextSteps: 5
});
