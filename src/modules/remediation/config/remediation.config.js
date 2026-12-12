/**
 * Configuration for M4 — Remediation Intelligence.
 *
 * Everything M4 recommends is derived from deterministic rules: the
 * weights, thresholds and the safeguard playbook below. Keeping them in
 * one file makes the recommendations explainable (every number used in
 * prioritisation is visible here) and easy to calibrate.
 */

export const REMEDIATION_VERSION = '1.0.0';

export const REMEDIATION_RULE_SET = 'm4-deterministic-v1';


/**
 * Weight of a risk severity when prioritising the actions that mitigate
 * it. "unknown" is deliberately weighted above "low": missing evidence is
 * never treated as evidence of safety.
 */
export const SEVERITY_WEIGHT = Object.freeze({
  critical: 100,
  high: 75,
  medium: 45,
  unknown: 40,
  low: 20,
  informational: 5
});


/**
 * Severity order used for sorting and for "worst of" calculations.
 */
export const SEVERITY_ORDER = Object.freeze([
  'critical',
  'high',
  'medium',
  'unknown',
  'low',
  'informational'
]);


/**
 * Priority levels for mitigation actions.
 *
 *   P1 — must be done before release (release-blocking)
 *   P2 — should be done before release
 *   P3 — recommended follow-up
 */
export const PRIORITY_LEVELS = Object.freeze({
  P1: {
    label: 'Before release (blocking)',
    minScore: 85
  },
  P2: {
    label: 'Before release (recommended)',
    minScore: 40
  },
  P3: {
    label: 'Follow-up',
    minScore: 0
  }
});


/**
 * Score adjustments applied on top of the worst mitigated risk.
 */
export const PRIORITY_ADJUSTMENTS = Object.freeze({
  // Each additional risk mitigated by the same action (capped).
  perAdditionalRisk: 6,
  maxAdditionalRisks: 3,

  // Containment (staged rollout, rollback, monitoring) limits impact but
  // removes no cause: it scores below a fix for the same risk and gets no
  // bonus for the number of risks it touches.
  containmentPenalty: 10,

  // An unresolved direct blocker stops the change from proceeding.
  directBlocker: 15,

  // Fixing the cause (reusing a proven fix or building a safeguard) comes
  // before the tests that verify it.
  removesCause: 10,

  // History names a mechanism the change does not mention.
  hiddenRisk: 10,

  // Each historical record supporting the action (capped).
  perHistoricalRecord: 4,
  maxHistoricalRecords: 3,

  // Effort penalty: a cheap action that removes a risk goes first.
  effort: {
    low: 0,
    medium: -3,
    high: -6
  }
});


/**
 * Relative effort of each action type. Used for ordering and for the
 * effort estimate of each remediation strategy. It is an indication for
 * planning, not a time estimate.
 */
export const ACTION_EFFORT = Object.freeze({
  dependency: 'medium',
  coordination: 'low',
  test: 'medium',
  safeguard: 'high',
  'fix-reuse': 'medium',
  'root-cause-review': 'medium',
  lesson: 'low',
  investigation: 'low',
  documentation: 'low',
  rollout: 'medium',
  monitoring: 'low',
  governance: 'low',
  'evidence-gap': 'low'
});


/**
 * Plain-language names of the action types.
 */
export const ACTION_TYPE_LABELS = Object.freeze({
  dependency: 'Resolve dependency',
  coordination: 'Coordinate with affected teams',
  test: 'Add verification test',
  safeguard: 'Build safeguard',
  'fix-reuse': 'Reuse a proven fix',
  'root-cause-review': 'Review why a fix did not hold',
  lesson: 'Apply a documented lesson',
  investigation: 'Investigate',
  documentation: 'Update documentation',
  rollout: 'Safe rollout',
  monitoring: 'Monitoring and alerting',
  governance: 'Close governance gap',
  'evidence-gap': 'Close evidence gap'
});


/**
 * Execution phase of each action type in the mitigation plan.
 */
export const ACTION_PHASE = Object.freeze({
  dependency: 'before-release',
  coordination: 'before-release',
  test: 'before-release',
  safeguard: 'before-release',
  'fix-reuse': 'before-release',
  'root-cause-review': 'before-release',
  lesson: 'before-release',
  investigation: 'before-release',
  documentation: 'before-release',
  governance: 'before-release',
  'evidence-gap': 'before-release',
  rollout: 'during-release',
  monitoring: 'during-release'
});


export const PLAN_PHASES = Object.freeze([
  {
    id: 'before-release',
    title: 'Before release',
    description: 'Resolve dependencies, add safeguards and verification, and close evidence gaps.'
  },
  {
    id: 'during-release',
    title: 'During rollout',
    description: 'Contain the blast radius with a staged rollout, monitoring and a rehearsed rollback.'
  },
  {
    id: 'after-release',
    title: 'Follow-up',
    description: 'Lower-priority improvements that can follow the release.'
  }
]);


/**
 * Engineering safeguards per failure mechanism (the same mechanism IDs as
 * M2's FAILURE_MECHANISMS). When history offers no reusable fix for a
 * mechanism, M4 proposes these safeguards ("new safeguards" strategy).
 *
 * Each entry lists concrete design steps and how to know the safeguard
 * works. They are generic engineering practice, not a claim about this
 * code base; engineers must adapt them.
 */
export const SAFEGUARD_PLAYBOOK = Object.freeze({

  timeout: {
    title: 'Bound every downstream call with explicit timeouts',
    steps: [
      'Set an explicit timeout on each downstream call the change touches, below the caller\'s own deadline.',
      'Propagate the request deadline so downstream work stops when the caller has given up.',
      'Return a defined, retry-safe error when a timeout fires instead of an unknown state.'
    ],
    verification: 'Fault-injection test that delays downstream responses past the timeout and asserts a defined error.'
  },

  retry: {
    title: 'Make retries bounded, backed off and selective',
    steps: [
      'Cap retry attempts and the total retry time (retry budget).',
      'Use exponential backoff with jitter between attempts.',
      'Retry only errors that are known to be transient, and only operations that are safe to repeat.'
    ],
    verification: 'Test or reviewed configuration showing the attempt cap, backoff and non-retryable error handling.'
  },

  'duplicate-processing': {
    title: 'Make the operation idempotent',
    steps: [
      'Require an idempotency key for every request that causes a side effect (for example a charge).',
      'Store processed keys with their result and return the stored result for repeats.',
      'Make the key check and the side effect atomic so concurrent repeats cannot both succeed.'
    ],
    verification: 'Regression test that replays the same request, including after a timeout, and asserts exactly one side effect.'
  },

  concurrency: {
    title: 'Serialise conflicting updates',
    steps: [
      'Identify shared state the change writes and guard it with optimistic versioning or a unique constraint.',
      'Handle the conflict path explicitly (retry with fresh state or reject).',
      'Avoid read-modify-write sequences without a guard.'
    ],
    verification: 'Test that sends identical requests in parallel and asserts one committed result.'
  },

  locking: {
    title: 'Keep transactions short and lock order consistent',
    steps: [
      'Acquire locks in a consistent order across code paths.',
      'Keep transactions short and avoid remote calls while holding locks.',
      'Set lock timeouts and handle them as a defined error.'
    ],
    verification: 'Test under lock contention showing no deadlock and handled lock timeouts.'
  },

  overload: {
    title: 'Protect the service from overload',
    steps: [
      'Apply rate limiting or a concurrency limit at the entry point the change affects.',
      'Add a circuit breaker so failing dependencies are not hammered by retries.',
      'Shed load with a defined response before resources are exhausted.'
    ],
    verification: 'Load test at expected peak, including retry traffic, with limits and breaker behaviour observed.'
  },

  network: {
    title: 'Tolerate network faults',
    steps: [
      'Treat connection resets and partial responses as transient, with bounded retries.',
      'Make writes safe to repeat before retrying them.',
      'Alert on elevated network error rates.'
    ],
    verification: 'Fault-injection test with latency, packet loss and resets showing recovery without data loss.'
  },

  'external-dependency': {
    title: 'Isolate the external dependency',
    steps: [
      'Wrap calls to the dependency with a timeout, circuit breaker and fallback behaviour.',
      'Decide what the user sees when the dependency is down (degrade, queue or fail clearly).',
      'Alert when the dependency error rate rises.'
    ],
    verification: 'Test with the dependency stubbed to fail, plus a defined alert.'
  },

  'resource-exhaustion': {
    title: 'Bound resource usage',
    steps: [
      'Set explicit pool sizes and queue limits for connections and workers the change uses.',
      'Release resources on every error path.',
      'Monitor pool saturation and memory.'
    ],
    verification: 'Soak test with resource metrics showing no leak or exhaustion.'
  },

  configuration: {
    title: 'Validate and stage configuration changes',
    steps: [
      'Validate the configuration automatically in CI before deployment.',
      'Roll configuration out progressively, starting with a small scope.',
      'Keep the previous configuration ready to restore.'
    ],
    verification: 'CI validation for the configuration and a staged rollout plan.'
  },

  'data-consistency': {
    title: 'Detect and repair inconsistent data',
    steps: [
      'Write related records in one transaction or with an outbox pattern.',
      'Add a reconciliation job or query that detects divergence.',
      'Define how inconsistencies found by reconciliation are repaired.'
    ],
    verification: 'Reconciliation results after failure scenarios showing no lost or inconsistent updates.'
  },

  deployment: {
    title: 'Make the change easy to roll back',
    steps: [
      'Ship the change behind a feature flag that can be turned off without a deploy.',
      'Keep schema and data changes backward compatible until the release is confirmed.',
      'Rehearse the rollback path before release.'
    ],
    verification: 'Documented and rehearsed rollback or a tested feature flag.'
  }

});


/**
 * Containment actions used when the blast radius or historical risk is
 * high. They reduce impact if something goes wrong; they do not remove the
 * root cause, so they complement a fix rather than replace it.
 */
export const CONTAINMENT_PLAYBOOK = Object.freeze({

  stagedRollout: {
    title: 'Roll out gradually behind a feature flag',
    steps: [
      'Release the change behind a feature flag, off by default.',
      'Enable it for a small share of traffic first and widen it in stages.',
      'Define the signals that stop the rollout (error rate, latency, business metrics).'
    ],
    completionCriteria: 'A feature flag exists and the staged rollout plan with stop signals is written down.',
    expectedEvidence: 'Feature flag configuration and rollout plan.'
  },

  rollback: {
    title: 'Prepare and rehearse the rollback',
    steps: [
      'Write down the rollback steps for this change, including data and configuration.',
      'Rehearse the rollback in a non-production environment.',
      'Name who decides on and performs a rollback during the release.'
    ],
    completionCriteria: 'Rollback steps are documented and have been rehearsed once.',
    expectedEvidence: 'Rollback runbook entry and rehearsal record.'
  },

  monitoring: {
    title: 'Monitor the affected services during rollout',
    steps: [
      'Identify dashboards and alerts for the affected services.',
      'Add alerts for the failure modes history warns about, if missing.',
      'Watch them actively during each rollout stage.'
    ],
    completionCriteria: 'Alerts exist for the affected services and an owner watches them during rollout.',
    expectedEvidence: 'Alert definitions or dashboard links for the affected services.'
  }

});


export const LIMITS = Object.freeze({
  maxActions: 40,
  maxDocumentationActions: 3,
  maxLessonActions: 3,
  maxHistoricalFixes: 8,
  maxFindings: 25
});
