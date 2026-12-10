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
