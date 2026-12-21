/**
 * M3 — Change Governance: shared constants and the default policy.
 *
 * Everything that decides governance outcomes lives in plain data here so
 * that rules stay deterministic and reviewable: the same snapshot, the
 * same upstream results and the same policy always produce the same
 * obligations.
 */

export const GOVERNANCE_SCHEMA_VERSION = '1.0.0';

export const GOVERNANCE_RULE_SET = 'm3-governance-rules-v1';


// ---------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------

export const RULES = Object.freeze({
  PRIOR_HISTORICAL_INCIDENT: 'PRIOR_HISTORICAL_INCIDENT',
  STALE_DOCUMENTATION: 'STALE_DOCUMENTATION',
  CROSS_TEAM_REVIEW: 'CROSS_TEAM_REVIEW',
  UNRESOLVED_DEPENDENCY: 'UNRESOLVED_DEPENDENCY',
  MISSING_VALIDATION_EVIDENCE: 'MISSING_VALIDATION_EVIDENCE',
  CODE_RISK_REVIEW: 'CODE_RISK_REVIEW'
});

export const RULE_KEYS = Object.freeze(Object.values(RULES));

// Human-readable rule names and the obligation category each rule emits.
export const RULE_DEFINITIONS = Object.freeze({
  PRIOR_HISTORICAL_INCIDENT: {
    name: 'Prior historical incident',
    category: 'prevention-check'
  },
  STALE_DOCUMENTATION: {
    name: 'Stale documentation',
    category: 'documentation'
  },
  CROSS_TEAM_REVIEW: {
    name: 'Cross-team review',
    category: 'cross-team-review'
  },
  UNRESOLVED_DEPENDENCY: {
    name: 'Unresolved dependency',
    category: 'dependency'
  },
  MISSING_VALIDATION_EVIDENCE: {
    name: 'Missing validation evidence',
    category: 'validation-evidence'
  },
  CODE_RISK_REVIEW: {
    name: 'Code risk review',
    category: 'code-risk'
  }
});


// ---------------------------------------------------------------------
// Severities (same vocabulary as the shared module-result contract)
// ---------------------------------------------------------------------

export const SEVERITIES = Object.freeze([
  'critical',
  'high',
  'medium',
  'low',
  'informational',
  'unknown'
]);

const SEVERITY_RANK = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  informational: 1,
  unknown: 0
};

/**
 * Numeric rank for sorting. "unknown" sorts between medium and high:
 * missing evidence is never treated as low risk.
 */
export function severitySortKey(severity) {
  return severity === 'unknown' ? 3.5 : (SEVERITY_RANK[severity] ?? 0);
}

/** Highest of the given severities ("unknown" only if nothing is known). */
export function maxSeverity(severities) {
  const known = severities.filter(item => item && item !== 'unknown');

  if (known.length === 0) {
    return severities.includes('unknown') ? 'unknown' : 'informational';
  }

  return known.reduce((best, item) =>
    (SEVERITY_RANK[item] ?? 0) > (SEVERITY_RANK[best] ?? 0) ? item : best
  );
}

/**
 * True when `severity` meets the policy threshold. Unknown severity always
 * passes: missing data must never silently suppress an obligation.
 */
export function meetsThreshold(severity, threshold) {
  if (severity === 'unknown') return true;

  return (SEVERITY_RANK[severity] ?? 0) >= (SEVERITY_RANK[threshold] ?? 0);
}


// ---------------------------------------------------------------------
// Obligation lifecycle
// ---------------------------------------------------------------------

export const STATUS = Object.freeze({
  REQUIRED: 'REQUIRED',
  IN_PROGRESS: 'IN_PROGRESS',
  BLOCKED: 'BLOCKED',
  PENDING_VERIFICATION: 'PENDING_VERIFICATION',
  VERIFIED: 'VERIFIED',
  WAIVED: 'WAIVED'
});

export const OPEN_STATUSES = new Set([
  STATUS.REQUIRED,
  STATUS.IN_PROGRESS,
  STATUS.BLOCKED,
  STATUS.PENDING_VERIFICATION
]);

export const TERMINAL_STATUSES = new Set([
  STATUS.VERIFIED,
  STATUS.WAIVED
]);

/**
 * Status changes a user may request directly (updateGovernanceStatus).
 * VERIFIED and WAIVED are deliberately absent: an obligation is verified
 * only through evidence verification, and waived only through an
 * authorised waiver.
 */
export const USER_TRANSITIONS = Object.freeze({
  REQUIRED: ['IN_PROGRESS', 'BLOCKED', 'PENDING_VERIFICATION'],
  IN_PROGRESS: ['REQUIRED', 'BLOCKED', 'PENDING_VERIFICATION'],
  BLOCKED: ['IN_PROGRESS', 'REQUIRED'],
  PENDING_VERIFICATION: ['IN_PROGRESS'],
  VERIFIED: [],
  WAIVED: []
});


// ---------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------

export const EVIDENCE_TYPES = Object.freeze({
  // Automatic: Jira status of a dependency, checked as the requesting user.
  JIRA_ISSUE_STATUS: 'jira-issue-status',
  JIRA_ISSUE: 'jira-issue',
  CONFLUENCE_PAGE: 'confluence-page',
  TEST_EXECUTION: 'test-execution',
  REVIEW_ACKNOWLEDGEMENT: 'review-acknowledgement',
  OTHER: 'other'
});

// Evidence types a user may submit (the rest are produced by the system
// or by an acknowledgement).
export const SUBMITTABLE_EVIDENCE_TYPES = new Set([
  EVIDENCE_TYPES.JIRA_ISSUE,
  EVIDENCE_TYPES.CONFLUENCE_PAGE,
  EVIDENCE_TYPES.TEST_EXECUTION,
  EVIDENCE_TYPES.OTHER
]);

export const EVIDENCE_STATUS = Object.freeze({
  SUBMITTED: 'SUBMITTED',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
  // The source could not be checked (for example Jira was unavailable).
  UNKNOWN: 'UNKNOWN',
  // The checking user cannot access the source.
  INACCESSIBLE: 'INACCESSIBLE',
  // System evidence whose source does not (yet) satisfy the requirement,
  // for example a dependency that is still open.
  NOT_SATISFIED: 'NOT_SATISFIED'
});

export const ACKNOWLEDGEMENT_TYPES = Object.freeze({
  // Records that a risk is known. Never resolves an obligation.
  RISK_ACKNOWLEDGED: 'RISK_ACKNOWLEDGED',
  // A reviewer's recorded review. Counts as review evidence when the
  // reviewer is independent of the change.
  REVIEW_COMPLETED: 'REVIEW_COMPLETED'
});


// ---------------------------------------------------------------------
// Default policy
// ---------------------------------------------------------------------

/**
 * Safe defaults. Every rule is enabled unless a stored project policy
 * explicitly disables it, and critical obligations cannot be waived unless
 * the policy explicitly allows it.
 */
export const DEFAULT_POLICY = Object.freeze({
  enabledRules: Object.freeze({
    PRIOR_HISTORICAL_INCIDENT: true,
    STALE_DOCUMENTATION: true,
    CROSS_TEAM_REVIEW: true,
    UNRESOLVED_DEPENDENCY: true,
    MISSING_VALIDATION_EVIDENCE: true,
    CODE_RISK_REVIEW: true
  }),

  // Minimum upstream severity that creates an obligation, per rule.
  // "unknown" always passes (see meetsThreshold).
  severityThresholds: Object.freeze({
    PRIOR_HISTORICAL_INCIDENT: 'medium',
    STALE_DOCUMENTATION: 'low',
    CROSS_TEAM_REVIEW: 'low',
    UNRESOLVED_DEPENDENCY: 'low',
    MISSING_VALIDATION_EVIDENCE: 'low',
    CODE_RISK_REVIEW: 'medium'
  }),

  // Documentation linked to the change is stale when its last revision is
  // older than this many days.
  staleDocumentDays: 180,

  // When a document's last revision date is unknown, ask for a review
  // (severity "unknown") instead of assuming it is current.
  reviewDocumentsWithUnknownAge: true,

  // Whether services owned by another team require a review.
  requireCrossTeamReview: true,

  // M1 service classifications that count as "affected" for cross-team
  // review. Potential (weak) associations are excluded by default.
  crossTeamServiceClassifications: Object.freeze(['inferred']),

  // Whether transitive (indirect) blockers create dependency obligations.
  includeTransitiveDependencies: true,

  // Validation activities that require evidence (RULE 5).
  requiredValidations: Object.freeze([
    Object.freeze({
      id: 'code-change-tests',
      appliesWhen: 'code-change',
      title: 'Provide test evidence for the code change',
      severity: 'medium',
      acceptedEvidenceTypes: Object.freeze([
        EVIDENCE_TYPES.TEST_EXECUTION,
        EVIDENCE_TYPES.JIRA_ISSUE,
        EVIDENCE_TYPES.OTHER
      ])
    })
  ]),

  // Verification and review must come from someone other than the person
  // who submitted the evidence / owns the change.
  requireIndependentVerification: true,

  // Severities whose obligations may be waived. Critical is excluded.
  waivableSeverities: Object.freeze([
    'high',
    'medium',
    'low',
    'informational',
    'unknown'
  ])
});

// Conditions RULE 5 understands.
export const VALIDATION_CONDITIONS = new Set([
  'code-change',
  'unreleased-release',
  'always'
]);


// ---------------------------------------------------------------------
// Bounds (keep stored records small and responses bounded)
// ---------------------------------------------------------------------

export const LIMITS = Object.freeze({
  MAX_OBLIGATIONS: 80,
  MAX_EVIDENCE_PER_OBLIGATION: 20,
  MAX_ACKNOWLEDGEMENTS_PER_OBLIGATION: 20,
  MAX_ACTIVITY_PER_OBLIGATION: 40,
  MAX_TEXT: 1000,
  MAX_REASON: 1000,
  MIN_WAIVER_REASON: 20,
  MAX_REFERENCE: 500,
  MAX_EVIDENCE_RECHECKS: 10
});

// Document titles that identify architectural or operational material.
export const OPERATIONAL_DOCUMENT_PATTERN =
  /\b(runbooks?|playbooks?|architecture|architectural|design|adr|operations?|operational|recovery|disaster|on-?call|sop|procedures?|incident response|failover|rollback|deployment guide)\b/i;
