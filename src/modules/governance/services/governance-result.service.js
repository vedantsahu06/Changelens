/**
 * Builds the M3 module result (shared module-result contract) from
 * governance obligations.
 *
 * This is what downstream modules consume (M4 today, release confidence
 * later):
 *   findings        — one per obligation that still needs action (not
 *                     VERIFIED and not WAIVED), with its lifecycle status;
 *   data.obligations — every obligation with a contract-friendly status:
 *                     VERIFIED is reported as "satisfied" (nothing left to
 *                     do), WAIVED stays "waived" (risk accepted, not
 *                     mitigated), the rest keep their lifecycle status;
 *   summary         — counts per status, unassigned and missing evidence.
 *
 * Generated obligations, upstream facts and verified evidence stay
 * distinguishable: obligations carry their `basis`, upstream references
 * are kept in `evidenceRefs`, and verified evidence is listed separately.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  STATUS,
  OPEN_STATUSES,
  EVIDENCE_STATUS,
  GOVERNANCE_RULE_SET,
  GOVERNANCE_SCHEMA_VERSION,
  severitySortKey
} from '../config/governance.config.js';

import {
  evidenceCoverage
} from './lifecycle.service.js';


function countBy(items, predicate) {
  return items.filter(predicate).length;
}


/**
 * Counts used by the overview, the module summary and M4.
 */
export function summarizeObligations(obligations) {
  const open = obligations.filter(item => OPEN_STATUSES.has(item.status));

  return {
    total: obligations.length,
    open: open.length,
    required: countBy(obligations, item => item.status === STATUS.REQUIRED),
    inProgress: countBy(obligations, item => item.status === STATUS.IN_PROGRESS),
    blocked: countBy(obligations, item => item.status === STATUS.BLOCKED),
    pendingVerification: countBy(obligations, item => item.status === STATUS.PENDING_VERIFICATION),
    verified: countBy(obligations, item => item.status === STATUS.VERIFIED),
    waived: countBy(obligations, item => item.status === STATUS.WAIVED),
    unassigned: countBy(open, item => !item.owner?.accountId),
    // Open obligations with no usable evidence at all (nothing verified or
    // waiting for verification).
    missingEvidence: countBy(open, item =>
      !(item.evidence || []).some(evidence =>
        evidence.verificationStatus === EVIDENCE_STATUS.VERIFIED ||
        evidence.verificationStatus === EVIDENCE_STATUS.SUBMITTED
      )
    ),
    // Evidence that could not be checked.
    unknownEvidence: obligations.reduce((total, item) =>
      total + countBy(item.evidence || [], evidence =>
        evidence.verificationStatus === EVIDENCE_STATUS.UNKNOWN ||
        evidence.verificationStatus === EVIDENCE_STATUS.INACCESSIBLE
      ), 0),
    openCritical: countBy(open, item => item.severity === 'critical'),
    openHigh: countBy(open, item => item.severity === 'high'),
    openUnknownSeverity: countBy(open, item => item.severity === 'unknown'),
    waivedCriticalOrHigh: countBy(obligations, item =>
      item.status === STATUS.WAIVED && ['critical', 'high'].includes(item.severity)
    ),
    noLongerDetected: countBy(obligations, item => item.detection?.state === 'no-longer-detected'),
    withMitigationTask: countBy(obligations, item => Boolean(item.mitigationTask?.issueKey))
  };
}


/**
 * Overall governance state for downstream consumers.
 */
function governanceStatus(summary) {
  if (summary.total === 0) return 'no-obligations';
  if (summary.blocked > 0 || summary.openCritical > 0) return 'blocked';
  if (summary.open > 0) return 'obligations-open';
  return 'all-obligations-closed';
}


function contractStatus(status) {
  if (status === STATUS.VERIFIED) return 'satisfied';
  return status.toLowerCase();
}


function findingFor(obligation) {
  return {
    id: obligation.id,
    category: obligation.category,
    ruleKey: obligation.ruleKey,
    basis: obligation.basis,
    severity: obligation.severity,
    status: contractStatus(obligation.status),
    lifecycleStatus: obligation.status,
    title: obligation.title,
    description: obligation.description,
    recommendation: obligation.recommendation,
    owner: obligation.owner?.displayName || obligation.owner?.accountId || null,
    completionCriteria: (obligation.completionCriteria || []).join(' '),
    requiredEvidence: (obligation.requiredEvidence || []).map(item => item.description),
    missingEvidence: evidenceCoverage(obligation).missing,
    sourceModule: obligation.sourceModule,
    sourceFindingIds: obligation.sourceFindingIds || [],
    entityIds: obligation.entityIds || [],
    evidenceRefs: obligation.evidenceRefs || [],
    detection: obligation.detection?.state || 'active',
    mitigationTaskKey: obligation.mitigationTask?.issueKey || null
  };
}


/**
 * @param {object}   input
 * @param {string}   input.snapshotId
 * @param {object[]} input.obligations
 * @param {object[]} [input.limitations]
 * @param {object}   [input.rules]        Per-rule evaluation status.
 * @param {object}   [input.metadata]
 */
export function buildGovernanceResult({
  snapshotId,
  obligations,
  limitations = [],
  rules = {},
  metadata = {}
}) {
  const ordered = [...obligations].sort((a, b) =>
    Number(OPEN_STATUSES.has(b.status)) - Number(OPEN_STATUSES.has(a.status)) ||
    severitySortKey(b.severity) - severitySortKey(a.severity) ||
    a.id.localeCompare(b.id)
  );

  const summary = summarizeObligations(ordered);

  const findings = ordered
    .filter(item => OPEN_STATUSES.has(item.status))
    .map(findingFor);

  const verifiedEvidence = ordered.flatMap(obligation =>
    (obligation.evidence || [])
      .filter(item => item.verificationStatus === EVIDENCE_STATUS.VERIFIED)
      .map(item => ({
        id: `m3:evidence:${obligation.id}:${item.id}`,
        obligationId: obligation.id,
        type: item.type,
        reference: item.sourceReference,
        verifiedBy: item.verifiedBy,
        verifiedAt: item.verifiedAt
      }))
  );

  return createModuleResult({
    module: 'M3',
    snapshotId,
    status: limitations.length > 0 ? MODULE_STATUS.PARTIAL : MODULE_STATUS.COMPLETED,
    summary: {
      governanceStatus: governanceStatus(summary),
      ...summary
    },
    findings,
    graphOverlay: {
      highlightedNodeIds: [...new Set(findings.flatMap(item => item.entityIds))]
    },
    evidence: verifiedEvidence,
    limitations,
    data: {
      obligations: ordered.map(obligation => ({
        ...findingFor(obligation),
        createdAt: obligation.createdAt,
        updatedAt: obligation.updatedAt,
        verifiedAt: obligation.verifiedAt,
        waived: obligation.status === STATUS.WAIVED
          ? {
              by: obligation.waiver?.authorizedBy || null,
              reason: obligation.waiver?.reason || null,
              at: obligation.waiver?.timestamp || null
            }
          : null
      })),
      rules
    },
    metadata: {
      ruleSet: GOVERNANCE_RULE_SET,
      governanceSchemaVersion: GOVERNANCE_SCHEMA_VERSION,
      ...metadata
    }
  });
}
