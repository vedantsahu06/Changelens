/**
 * M2 — Incident Memory configuration.
 *
 * Every tunable value used by the Incident Memory module lives in this
 * file so that the team can review and adjust it in one place.
 *
 * IMPORTANT: the project specifications describe the hybrid similarity
 * dimensions (semantic, graph, root-cause, technology, metadata and
 * solution effectiveness) but do not define numeric weights or
 * thresholds. The values below are provisional defaults chosen for the
 * MVP. They are configurable and must not be presented to users as a
 * probability of failure.
 */


export const INCIDENT_MEMORY_VERSION = '1.0.0';


/**
 * Weights for the hybrid similarity score.
 *
 * A dimension that cannot be evaluated for a record (for example, when
 * neither record mentions any technology) is excluded and the remaining
 * weights are re-normalised, so missing information never counts as
 * either a match or a mismatch.
 */
export const SIMILARITY_WEIGHTS = Object.freeze({

  // Wording overlap between the change and the historical record.
  semantic: 0.25,

  // Structural proximity inside the M0 context (links, services, components).
  graph: 0.25,

  // Shared failure mechanisms such as timeouts, retries or locking.
  rootCause: 0.25,

  // Shared technologies such as databases, caches or queues.
  technology: 0.10,

  // Shared labels, components and issue types.
  metadata: 0.15

});


/**
 * Relevance tiers used to label ranked matches.
 */
export const RELEVANCE_TIERS = Object.freeze({

  strong: 0.5,

  moderate: 0.3

});


/**
 * Bounds that keep execution time and response size predictable.
 */
export const LIMITS = Object.freeze({

  // Maximum number of historical records evaluated per run.
  maxRecords: 60,

  // Maximum number of ranked matches returned in module data.
  maxMatches: 15,

  // Maximum number of similar-issue findings emitted.
  maxSimilarIssueFindings: 5,

  // Maximum number of postmortem documents returned.
  maxPostmortems: 10,

  // Maximum number of lessons extracted per postmortem.
  maxLessonsPerDocument: 3,

  // Maximum characters kept for any extracted sentence.
  maxSentenceLength: 280,

  // Maximum characters of free text analysed per record.
  maxTextLength: 20000

});


/**
 * Failure mechanisms recognised in free text.
 *
 * These are used for root-cause similarity and root-cause pattern
 * detection. A mechanism detected from wording is an inference, not a
 * confirmed root cause, and is always labelled as such in the output.
 */
export const FAILURE_MECHANISMS = Object.freeze({

  timeout: {
    label: 'Timeouts',
    pattern: /\b(time-?outs?|timed[\s-]out)\b/i
  },

  retry: {
    label: 'Retry behaviour',
    pattern: /\b(retry|retries|retried|retrying|back-?off)\b/i
  },

  'duplicate-processing': {
    label: 'Duplicate processing / missing idempotency',
    pattern: /\b(duplicate[ds]?|double[\s-](charge|charges|payment|payments|processing)|idempoten\w*)\b/i
  },

  concurrency: {
    label: 'Concurrency and race conditions',
    pattern: /\b(concurren\w*|race[\s-]conditions?|simultaneous|parallel requests?)\b/i
  },

  locking: {
    label: 'Locking and transactions',
    pattern: /\b(locks?|locking|deadlocks?|lock contention)\b/i
  },

  overload: {
    label: 'Overload and rate limiting',
    pattern: /\b(overload\w*|throttl\w*|rate[\s-]limit\w*|saturat\w*|thundering herd|capacity)\b/i
  },

  network: {
    label: 'Network instability',
    pattern: /\b(network|connectivity|packet loss|dns|intermittent)\b/i
  },

  'external-dependency': {
    label: 'External dependency failure',
    pattern: /\b(gateway|third[\s-]party|upstream|downstream|external provider)\b/i
  },

  'resource-exhaustion': {
    label: 'Resource exhaustion',
    pattern: /\b(memory leak|out of memory|oom|connection pool|resource exhaustion|exhausted)\b/i
  },

  configuration: {
    label: 'Configuration error',
    pattern: /\b(misconfigur\w*|configuration (error|drift|change)|wrong config\w*)\b/i
  },

  'data-consistency': {
    label: 'Data consistency',
    pattern: /\b(inconsisten\w*|data corruption|out of sync|stale data|lost updates?)\b/i
  },

  deployment: {
    label: 'Deployment regression',
    pattern: /\b(rollbacks?|rolled back|bad deploy\w*|release regression)\b/i
  }

});


/**
 * Technologies recognised in free text, used for technology similarity.
 */
export const TECHNOLOGIES = Object.freeze({

  database: /\b(database|sql|postgres\w*|mysql|oracle|dynamodb|mongo\w*)\b/i,

  transaction: /\b(transactions?|transactional|commit|rollback)\b/i,

  'message-queue': /\b(queue|kafka|rabbitmq|sqs|pub\/?sub|event bus|message broker)\b/i,

  cache: /\b(cache|caching|redis|memcached)\b/i,

  'http-api': /\b(http|rest|api|endpoint|webhook)\b/i,

  grpc: /\bgrpc\b/i,

  gateway: /\bgateway\b/i,

  container: /\b(kubernetes|k8s|docker|container|pod)\b/i,

  serverless: /\b(lambda|serverless|function as a service)\b/i,

  mobile: /\b(mobile|android|ios)\b/i,

  scheduler: /\b(cron|scheduler|scheduled job|batch job)\b/i

});


/**
 * Markers identifying postmortem / post-incident review documents.
 */
export const POSTMORTEM_MARKERS =
  /\b(post-?mortems?|post mortems?|post-incident|post incident|incident review|pir|root cause analysis|rca|retrospective)\b/i;


/**
 * Markers identifying sentences that carry a documented lesson or a
 * prevention action inside a postmortem or a historical record.
 */
export const LESSON_MARKERS =
  /\b(lessons?|learned|learnt|action items?|follow-?ups?|prevent\w*|remediat\w*|recommend\w*|mitigat\w*|going forward|in future)\b/i;


/**
 * Patterns identifying an explicit root-cause statement in free text.
 */
export const ROOT_CAUSE_STATEMENT =
  /\b(?:root[\s-]cause|caused by|cause)\b\s*(?:was|is|:|-|–|—)?\s*([^.\n]{10,240})/i;


/**
 * Resolution names mapped to a fix-effectiveness classification.
 */
export const RESOLUTION_EFFECTIVENESS = Object.freeze({

  effective: [
    'done',
    'fixed',
    'resolved',
    'complete',
    'completed'
  ],

  ineffective: [
    "won't fix",
    "won't do",
    'wont fix',
    'wont do',
    'cannot reproduce',
    'incomplete',
    'declined',
    'abandoned',
    'rejected'
  ],

  duplicate: [
    'duplicate'
  ]

});


/**
 * Issue types that represent a prior failure when they appear in the
 * explicitly connected dependency context.
 */
export const FAILURE_ISSUE_TYPES = new Set([
  'bug',
  'incident',
  'problem',
  'defect',
  'post-incident review'
]);


/**
 * Words ignored when comparing wording between records.
 */
export const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'these', 'those',
  'into', 'when', 'where', 'which', 'should', 'would', 'could', 'must',
  'have', 'has', 'had', 'been', 'being', 'will', 'are', 'was', 'were',
  'not', 'but', 'all', 'any', 'can', 'its', 'our', 'their', 'there',
  'than', 'then', 'them', 'they', 'also', 'such', 'only', 'other',
  'add', 'update', 'modify', 'implement', 'ensure', 'create', 'change',
  'issue', 'task', 'work', 'using', 'use', 'used', 'via', 'per',
  'after', 'before', 'during', 'following', 'caused', 'cause',
  'description', 'summary', 'none', 'null', 'undefined'
]);


/**
 * Patterns identifying an explicitly written fix / resolution statement.
 */
export const RESOLUTION_STATEMENT =
  /\b(?:fix(?:ed)?|resolution|resolved by|solution|mitigation|mitigated by|workaround|remediation)\b\s*(?:was|is|:|-|–|—)\s*([^.\n]{10,240})/i;


/**
 * Words that indicate a connected work item is a verification activity
 * (a test, safeguard or validation) rather than ordinary work.
 */
export const VERIFICATION_MARKERS =
  /\b(tests?|testing|regression|verify|verification|validate|validation|safeguards?|guard|monitoring|alerting|chaos|load test)\b/i;


/**
 * Priorities and severities that represent a high-impact incident.
 */
export const HIGH_IMPACT_LEVELS = new Set([
  'highest',
  'critical',
  'blocker',
  'sev-1',
  'sev1',
  'sev 1',
  'p1',
  'p0',
  '1'
]);


/**
 * Records newer than this many days are labelled "recent".
 */
export const RECENT_DAYS = 180;


/**
 * Synonym groups. Words in the same group are compared as one concept so
 * that "double charge" and "duplicate payment" are recognised as related
 * wording. Each group maps to its first entry.
 */
export const SYNONYM_GROUPS = [
  ['duplicate', 'double', 'twice', 'duplicated', 'repeated'],
  ['retry', 'reattempt', 'resend', 'resubmit', 'retrying'],
  ['timeout', 'time-out', 'timed-out', 'deadline'],
  ['payment', 'charge', 'billing', 'checkout'],
  ['outage', 'downtime', 'unavailable', 'unavailability'],
  ['customer', 'user', 'client', 'shopper'],
  ['overload', 'saturation', 'throttling', 'congestion'],
  ['database', 'db', 'datastore'],
  ['idempotency', 'idempotent', 'idempotence'],
  ['lock', 'locking', 'mutex'],
  ['latency', 'slow', 'slowness', 'delay']
];


/**
 * Concrete prevention checks for each failure mechanism.
 *
 * When a mechanism recurs in history and also appears in the change, M2
 * proposes the matching check. Each check describes what to verify and
 * what passing evidence looks like, so M3 (governance) can turn it into
 * an obligation and S2 (verification) can confirm it.
 */
export const PREVENTION_CATALOGUE = Object.freeze({

  timeout: {
    title: 'Timeout handling test',
    check: 'Simulate slow and timed-out downstream calls and confirm the change uses bounded timeouts and returns a defined error instead of hanging.',
    evidence: 'Passing automated test that injects downstream timeouts.'
  },

  retry: {
    title: 'Retry policy test',
    check: 'Verify retries are bounded (maximum attempts), use exponential backoff with jitter, and are never applied to non-retryable errors.',
    evidence: 'Passing test or reviewed configuration showing retry limits and backoff.'
  },

  'duplicate-processing': {
    title: 'Idempotency regression test',
    check: 'Replay the same request several times, including after a timeout, and assert that exactly one side effect (for example one charge or one record) is produced.',
    evidence: 'Passing idempotency regression test covering repeated and timed-out requests.'
  },

  concurrency: {
    title: 'Concurrent request test',
    check: 'Send identical requests in parallel and assert that only one result is committed and no race condition corrupts state.',
    evidence: 'Passing concurrency test with parallel identical requests.'
  },

  locking: {
    title: 'Transaction locking test',
    check: 'Exercise the change under lock contention and confirm correct isolation, no deadlocks, and handled lock timeouts.',
    evidence: 'Passing test under contention or reviewed transaction design.'
  },

  overload: {
    title: 'Load and backpressure test',
    check: 'Run the change at expected peak load including retry traffic and confirm rate limiting, backpressure or circuit breaking prevents overload.',
    evidence: 'Load test results at or above expected peak.'
  },

  network: {
    title: 'Network fault injection test',
    check: 'Inject packet loss, latency and connection resets and confirm the change recovers without data loss.',
    evidence: 'Fault-injection test results.'
  },

  'external-dependency': {
    title: 'Dependency failure test',
    check: 'Simulate the external dependency being unavailable or erroring and confirm fallback behaviour, circuit breaking and alerting.',
    evidence: 'Passing test with the dependency stubbed to fail, plus an alert definition.'
  },

  'resource-exhaustion': {
    title: 'Resource limit soak test',
    check: 'Run a sustained soak test and monitor memory, connections and pool usage for leaks or exhaustion.',
    evidence: 'Soak test results with resource metrics.'
  },

  configuration: {
    title: 'Configuration validation check',
    check: 'Validate configuration changes automatically before deployment and roll them out progressively.',
    evidence: 'CI configuration validation and a staged rollout plan.'
  },

  'data-consistency': {
    title: 'Data reconciliation check',
    check: 'After failure scenarios, reconcile affected records and confirm no inconsistent or lost updates remain.',
    evidence: 'Reconciliation query or job results.'
  },

  deployment: {
    title: 'Rollback readiness check',
    check: 'Confirm a tested rollback path or feature flag exists for this change.',
    evidence: 'Documented and rehearsed rollback or feature flag.'
  }

});
