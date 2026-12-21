/**
 * Configuration for S3 — Knowledge Retention.
 *
 * S3 keeps verified mitigation outcomes and post-release lessons for future
 * changes. An outcome is only eligible when S2 (Verification Engine) has
 * verified it with proof; a person then signs it off explicitly before it
 * is written to the shared, permission-aware knowledge store.
 *
 * The knowledge store is organisation-wide (shared by the team on this
 * site), but reads are filtered as the current user: a retained outcome is
 * only shown to someone who can open the change it came from in Jira.
 */

export const KNOWLEDGE_RETENTION_VERSION = '1.0.0';

export const KNOWLEDGE_RETENTION_RULE_SET = 's3-knowledge-retention-v1';

export const KNOWLEDGE_SCHEMA_VERSION = 1;

// Version of the record checksum scheme. Version 2 hashes canonical JSON
// (object keys sorted recursively), so the checksum stays valid when Forge
// KVS returns an object with its keys in a different order.
export const KNOWLEDGE_CHECKSUM_VERSION = 2;


/**
 * Lifecycle state of one retained outcome record.
 *
 *   retained   signed off by a person and available to future changes
 *   withdrawn  removed from the trusted memory with a recorded reason;
 *              the audit entry stays in the record
 */
export const RETENTION_STATES = Object.freeze({
  RETAINED: 'retained',
  WITHDRAWN: 'withdrawn'
});

export const RETENTION_STATE_LABELS = Object.freeze({
  retained: 'Retained',
  withdrawn: 'Withdrawn'
});


/**
 * Stage of the current change's knowledge retention.
 */
export const RETENTION_STAGES = Object.freeze({
  NOTHING_TO_RETAIN: 'nothing-to-retain',
  WAITING_FOR_VERIFIED_OUTCOMES: 'waiting-for-verified-outcomes',
  READY_TO_RETAIN: 'ready-to-retain',
  PARTIALLY_RETAINED: 'partially-retained',
  RETAINED: 'retained',
  NEEDS_REVIEW: 'needs-review'
});

export const RETENTION_STAGE_LABELS = Object.freeze({
  'nothing-to-retain': 'Nothing to retain',
  'waiting-for-verified-outcomes': 'Waiting for verified outcomes',
  'ready-to-retain': 'Ready to retain',
  'partially-retained': 'Partly retained',
  retained: 'Retained',
  'needs-review': 'Needs review'
});


/**
 * Retention policy. The verified-only and sign-off gates are always
 * enforced by the request handler; they are listed here so the rule is
 * visible in one place.
 */
export const RETENTION_POLICY = Object.freeze({
  requireVerifiedOutcome: true,
  requireSignOff: true,
  retentionDays: 365
});


export const LIMITS = Object.freeze({
  maxEntriesPerIssue: 30,
  maxSharedOutcomes: 50,
  maxOutcomesInResult: 20,
  maxLessonLength: 2000,
  maxReasonLength: 1000,
  maxTitleLength: 200,
  maxDetailLength: 300,
  maxHistory: 80,
  maxIndexIssues: 200,
  maxRecordBytes: 230 * 1024
});
