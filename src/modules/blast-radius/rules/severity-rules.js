/**
 * Deterministic severity rules for M1 (Blast Radius).
 *
 * Every rule is a small pure function so the full rule set can be read,
 * reviewed and unit tested in one place. Severities use the shared
 * module-result vocabulary:
 *   critical | high | medium | low | informational | unknown
 *
 * Guiding principle: missing or inaccessible data produces "unknown",
 * never a lower severity. Absence of evidence is not evidence of safety.
 */

export const WORK_STATE = Object.freeze({
  RESOLVED: 'resolved',
  UNRESOLVED: 'unresolved',
  UNKNOWN: 'unknown'
});

// Highest first. "unknown" is ranked separately (see compareSeverity).
const SEVERITY_RANK = Object.freeze({
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  informational: 1
});

/**
 * Determines whether a work item is resolved, using Jira's status
 * category ("new" | "indeterminate" | "done"). Status *names* are
 * customisable per workflow, so they are never used for this decision.
 */
export function resolveWorkState(issue) {
  if (!issue || issue.collectionStatus === 'failed') {
    return WORK_STATE.UNKNOWN;
  }

  if (issue.statusCategory === 'done') {
    return WORK_STATE.RESOLVED;
  }

  if (
    issue.statusCategory === 'new' ||
    issue.statusCategory === 'indeterminate'
  ) {
    return WORK_STATE.UNRESOLVED;
  }

  return WORK_STATE.UNKNOWN;
}

/**
 * Severity of a prerequisite (blocker / dependency) of the change.
 *
 * @param {object} input
 * @param {string} input.state           WORK_STATE of the prerequisite.
 * @param {number} input.hops            1 = direct, >1 = transitive.
 * @param {boolean} input.chainResolved  A work item between the change
 *                                       and this prerequisite is resolved.
 * @returns {string|null} null when the item needs no finding.
 */
export function prerequisiteSeverity({ state, hops, chainResolved }) {
  if (state === WORK_STATE.RESOLVED) return null;

  if (state === WORK_STATE.UNKNOWN) return 'unknown';

  if (hops <= 1) return 'high';

  // A resolved intermediate item means this blocker no longer gates the
  // change through this path, but it is still unfinished upstream work.
  return chainResolved ? 'low' : 'medium';
}

/**
 * Severity of downstream work that depends on the change.
 */
export function dependentSeverity({ state, hops }) {
  if (state === WORK_STATE.RESOLVED) return null;

  if (state === WORK_STATE.UNKNOWN) return 'unknown';

  return hops <= 1 ? 'medium' : 'low';
}

/**
 * Parses a service tier into a number (1 = most critical) or null when
 * the tier is unavailable or unrecognised.
 */
export function parseServiceTier(service) {
  if (!service || service.metadataStatus !== 'collected') {
    return null;
  }

  const raw = service.tier;

  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return raw;
  }

  const match = String(raw ?? '').match(/(\d+)/);

  if (!match) return null;

  const tier = Number(match[1]);

  return tier > 0 ? tier : null;
}

/**
 * Severity of a service in the blast radius.
 *
 * @param {object} input
 * @param {number|null} input.tier
 * @param {string} input.classification "inferred" | "potential"
 */
export function serviceSeverity({ tier, classification }) {
  if (tier === null || tier === undefined) return 'unknown';

  if (classification === 'inferred') {
    return tier === 1 ? 'high' : 'medium';
  }

  return tier === 1 ? 'medium' : 'low';
}

/**
 * Orders severities from most to least severe for sorting.
 * "unknown" sorts directly after "high" so it is never buried below
 * routine findings.
 */
export function severitySortKey(severity) {
  if (severity === 'unknown') return 3.5;

  return SEVERITY_RANK[severity] ?? 0;
}

/**
 * Overall impact severity: the highest *known* severity among findings
 * (informational footprint findings do not count as impact).
 *
 * If no finding carries a known impact severity, the result is
 * "unknown" when any finding is unknown or the analysis has limitations,
 * otherwise "low" (nothing found in complete context).
 *
 * Unknown factors alongside a known severity are reported separately
 * (summary.unknownFactors) rather than hidden.
 */
export function overallSeverity(findings, hasLimitations) {
  let best = null;

  for (const finding of findings) {
    const rank = SEVERITY_RANK[finding.severity];

    if (rank && (!best || rank > SEVERITY_RANK[best])) {
      best = finding.severity;
    }
  }

  if (best && best !== 'informational') return best;

  const anyUnknown = findings.some(
    finding => finding.severity === 'unknown'
  );

  if (anyUnknown || hasLimitations) return 'unknown';

  return 'low';
}
