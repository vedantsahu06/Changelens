/**
 * Configuration for S2 — Verification Engine.
 *
 * S2 is a workflow module. S1 tracks the approved mitigation plan until
 * its Jira work is done; S2 decides whether each finished action actually
 * achieved what the plan required, with proof. Only a verified action
 * counts as mitigating its risk in M4 and M5: finished work that nobody
 * verified keeps the risk (and any release blocker) open.
 *
 * All states, labels and limits S2 uses are kept here so the behaviour is
 * visible in one place.
 */

export const VERIFICATION_VERSION = '1.0.0';

export const VERIFICATION_RULE_SET = 's2-verification-v1';

export const VERIFICATION_SCHEMA_VERSION = 1;


/**
 * Verification state of one planned action:
 *
 *   not-ready           the Jira work is not finished yet (or not tracked)
 *   ready               the work is done; nobody has verified the outcome
 *   verified            a person confirmed the outcome against the plan's
 *                       definition of done, with at least one proof
 *   failed              a person checked the outcome and it did not meet
 *                       the definition of done: reassess the plan
 *   closed-without-fix  the Jira work was closed with a resolution such
 *                       as "Won't Do" or "Duplicate": closing it did not
 *                       mitigate anything, so the plan must be reassessed
 *   stale               it was verified, but something changed since
 *                       (the work was reopened or the definition of done
 *                       was edited, or a proof was deleted): verify again
 *   unavailable         the Jira work cannot be read by this user
 */
export const VERIFICATION_STATES = Object.freeze({
  NOT_READY: 'not-ready',
  READY: 'ready',
  VERIFIED: 'verified',
  FAILED: 'failed',
  CLOSED_WITHOUT_FIX: 'closed-without-fix',
  STALE: 'stale',
  UNAVAILABLE: 'unavailable'
});

export const VERIFICATION_STATE_LABELS = Object.freeze({
  'not-ready': 'Work not finished',
  ready: 'Ready to verify',
  verified: 'Verified',
  failed: 'Verification failed',
  'closed-without-fix': 'Closed without a fix',
  stale: 'Verify again',
  unavailable: 'Work not visible'
});

/**
 * States in which the action needs the plan to be reassessed (S1: track
 * follow-up work, or drop the action and accept the risk).
 */
export const REASSESS_STATES = new Set(['failed', 'closed-without-fix']);

/**
 * States in which a person can record a verification now.
 */
export const VERIFIABLE_STATES = new Set(['ready', 'stale', 'failed']);


/**
 * Outcomes a person can record.
 */
export const OUTCOMES = Object.freeze({
  VERIFIED: 'verified',
  FAILED: 'failed'
});


/**
 * Jira resolutions that close an issue without doing the work. Matched
 * case-insensitively on the resolution name.
 */
export const NON_FIX_RESOLUTIONS = Object.freeze([
  "won't do",
  "won't fix",
  'wont do',
  'wont fix',
  'duplicate',
  'cannot reproduce',
  "can't reproduce",
  'declined',
  'rejected',
  'abandoned',
  'obsolete',
  'invalid',
  'incomplete',
  'not a bug'
]);


/**
 * Kinds of proof:
 *
 *   attachment   a file attached to the Jira work (test report, screenshot)
 *   jira         another Jira issue (a test execution, QA ticket, review)
 *   confluence   a Confluence page on this site (runbook, review notes)
 *   link         any other https link (CI run, pull request, dashboard).
 *                ChangeLens cannot open it, so it is shown as "not checked".
 */
export const PROOF_KINDS = Object.freeze({
  ATTACHMENT: 'attachment',
  JIRA: 'jira',
  CONFLUENCE: 'confluence',
  LINK: 'link'
});

export const PROOF_KIND_LABELS = Object.freeze({
  attachment: 'Attachment',
  jira: 'Jira issue',
  confluence: 'Confluence page',
  link: 'Link'
});


/**
 * Verification policy. Defaults are deliberately strict about evidence and
 * lenient about process, so a small team can still use it.
 */
export const POLICY = Object.freeze({
  // A verification needs at least this many proofs.
  minProofs: 1,
  // Whether the person who did the work may verify it. When allowed it is
  // recorded and flagged ("self-verified"), never hidden.
  allowSelfVerification: true,
  // Work resolved this long after a verification counts as reopened.
  reopenGraceMs: 2 * 60 * 1000
});


export const LIMITS = Object.freeze({
  maxProofs: 8,
  maxNoteLength: 2000,
  maxReasonLength: 1000,
  maxLinkLength: 2000,
  maxTitleLength: 200,
  maxAttempts: 10,
  maxHistory: 80,
  maxAttachmentsPerWork: 25,
  maxProofChecks: 100
});
