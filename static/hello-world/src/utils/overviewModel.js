/**
 * Builds the Overview tab model from M0 context, the M1 Blast Radius
 * result (already folded into the M0 overview by selectOverview) and the
 * M2 Incident Memory result.
 *
 * The Overview used to compute its heading and tiles from M0 data only,
 * while the key findings came from M2. On an issue such as PLAT-30 that
 * produced a contradiction: a high-severity finding under a neutral
 * "Context collected" heading and tiles showing 0. This module derives
 * the heading, the tiles and the finding list from the same inputs so
 * they always agree.
 *
 * Pure functions only (no React), so they can be unit-tested with Node.
 */

import {
  selectIncidentMemoryFindings
} from './incidentMemorySelectors.js';

import {
  describeBlockers
} from './releaseConfidenceSelectors.js';


const TONE_ORDER = {
  danger: 0,
  warning: 1,
  neutral: 2
};

const RISK_ORDER = ['critical', 'high', 'medium', 'low', 'informational'];

function isRisk(level, levels) {

  return levels.includes(level);

}


/**
 * Keys of Jira issues an M2 finding points at, from its evidence refs
 * ("M2:evidence:issue:KEY").
 */
function findingIssueKeys(finding) {

  return (finding.evidence || [])
    .map(ref => String(ref).match(/^M2:evidence:issue:(.+)$/)?.[1])
    .filter(Boolean);

}


/**
 * Unresolved, connected records from M2 (downstream work, open related
 * bugs and unresolved previous incidents), keyed by issue key.
 */
function openConnectedRecords(result) {

  const records = new Map();

  for (const match of result?.data?.historicalMatches || []) {

    if (!match?.key || !match.explicitlyLinked) continue;

    const open =
      match.fixEffectiveness === 'unresolved' ||
      (match.statusCategory && match.statusCategory !== 'done');

    if (!open) continue;

    records.set(match.key, match);

  }

  return records;

}


function plural(count, singular, pluralForm = `${singular}s`) {

  return `${count} ${count === 1 ? singular : pluralForm}`;

}


/**
 * One line stating the M1 blast radius severity, or null without M1.
 * Partial coverage is stated so missing data is never read as an
 * absence of risk.
 */
function impactLineFor(metrics) {

  if (!metrics.impactSeverity) return null;

  return `Blast radius impact: ${metrics.impactSeverity}` +
    (metrics.impactCoverage === 'partial' ? ' (based on partial context)' : '');

}


/**
 * Change assessment heading.
 */
function buildAssessment(params) {

  return {
    ...reconcileWithRelease(assessmentHeading(params), params.releaseConfidence),
    impactLine: impactLineFor(params.overview.metrics)
  };

}


/**
 * Keeps the heading consistent with the M5 release verdict shown right
 * below it. The heading is derived from M0, M1 and M2; M5 also sees M4's
 * plan and (once available) M3's governance results, so it can know more:
 *
 *   - M5 blocked but the heading is not alarming: the heading says the
 *     release is blocked and why.
 *   - The heading says "No known risks found" but M5 is not ready: the
 *     heading keeps its facts but loses the success tone and states what
 *     is still open, so the two never contradict each other.
 */
function reconcileWithRelease(heading, releaseConfidence) {

  const result = releaseConfidence?.status === 'ready' ? releaseConfidence.result : null;

  const summary = result?.summary;

  if (!summary?.verdict || heading.title === 'Context validation failed') return heading;

  if (summary.verdict === 'blocked' && heading.tone !== 'danger') {

    return {
      title: 'Release blocked by open conditions',
      description: describeBlockers(summary) || summary.headline,
      tone: 'danger'
    };

  }

  if (heading.tone === 'success' && summary.verdict !== 'ready') {

    return {
      title: summary.verdict === 'conditional' ? 'Review recommended' : heading.title,
      description: summary.headline || heading.description,
      tone: summary.verdict === 'conditional' ? 'warning' : 'neutral'
    };

  }

  return heading;

}


function assessmentHeading({ overview, incidentMemory, openRecords }) {

  const { metrics, graphIntegrity, validationStatus } = overview;

  const status = incidentMemory?.status;

  const result = status === 'ready' ? incidentMemory.result : null;

  const summary = result?.summary || null;

  const historicalRisk = summary?.historicalRisk || null;

  const relatedRisk = summary?.relatedRisk || null;

  const downstream = summary?.downstreamRisks || 0;

  const unresolvedRelated = summary?.unresolvedRelatedIssues || 0;


  if (graphIntegrity === 'failed' || validationStatus === 'invalid') {

    return {
      title: 'Context validation failed',
      description: 'The engineering context has integrity errors. Refresh before relying on this analysis.',
      tone: 'danger'
    };

  }

  if (metrics.unresolvedBlockers > 0) {

    return {
      title: 'Blocked by unresolved work',
      description: `${plural(metrics.unresolvedBlockers, 'blocking work item')} must be resolved before this change can proceed.`,
      tone: 'danger'
    };

  }

  if (isRisk(historicalRisk, ['critical', 'high'])) {

    return {
      title: 'Similar changes have failed before',
      description: summary.headline,
      tone: 'danger'
    };

  }

  // M1: high impact without unresolved direct blockers comes from other
  // blast radius findings (for example a critical service).

  if (isRisk(metrics.impactSeverity, ['critical', 'high'])) {

    return {
      title: 'High-impact change',
      description: 'The blast radius includes high-severity impact. Review the affected services and dependent work.',
      tone: 'danger'
    };

  }

  if (isRisk(relatedRisk, ['critical', 'high'])) {

    return {
      title: downstream > 0
        ? 'High-priority work depends on this change'
        : 'High-priority related issues are open',
      description: summary.headline,
      tone: 'danger'
    };

  }

  if (metrics.unknownBlockers > 0) {

    return {
      title: 'Blocker status unverified',
      description: 'Some blocking dependencies have incomplete status information.',
      tone: 'warning'
    };

  }

  if (metrics.transitiveBlockers > 0) {

    return {
      title: 'Transitive blockers identified',
      description: `${plural(metrics.transitiveBlockers, 'upstream work item')} indirectly gate this change.`,
      tone: 'warning'
    };

  }

  if (
    isRisk(historicalRisk, ['medium']) ||
    isRisk(relatedRisk, ['medium']) ||
    unresolvedRelated > 0
  ) {

    return {
      title: 'Review recommended',
      description: summary.headline,
      tone: 'warning'
    };

  }

  if (metrics.impactSeverity === 'medium') {

    return {
      title: 'Review recommended',
      description: 'The blast radius includes medium-severity impact. Review the affected work and services.',
      tone: 'warning'
    };

  }

  if (metrics.unresolvedIncidents > 0 || openRecords.size > 0) {

    return {
      title: 'Open incidents need attention',
      description: 'Related unresolved incidents should be investigated before release.',
      tone: 'warning'
    };

  }

  if (status === 'loading' || status === 'idle') {

    return {
      title: 'No blockers found',
      description: 'Checking incident history for this change…',
      tone: 'neutral'
    };

  }

  if (result) {

    const complete = result.status === 'completed' && historicalRisk === 'none-detected';

    return {
      title: 'No known risks found',
      description: complete
        ? 'No blockers, open incidents or past failures were found for this change.'
        : 'No blockers, open incidents or past failures were found. Some sources could not be checked, so review the limitations in Evidence.',
      tone: 'success'
    };

  }

  return {
    title: 'No blockers found',
    description: 'No unresolved blockers were found. Incident history could not be analysed.',
    tone: 'neutral'
  };

}


/**
 * The four Overview tiles.
 */
function buildMetrics({ overview, incidentMemory, openRecords }) {

  const { metrics } = overview;

  const status = incidentMemory?.status;

  const pending = status === 'loading' || status === 'idle';

  const result = status === 'ready' ? incidentMemory.result : null;

  const summary = result?.summary || null;


  // Open incidents and bugs: M0 operational incidents plus M2's open,
  // explicitly connected records, counted once per issue key.

  const openKeys = new Set([
    ...overview.unresolvedIncidents.map(incident => incident.key),
    ...openRecords.keys()
  ]);

  const downstreamOpen = [...openRecords.values()].filter(
    record => record.recordClass === 'DOWNSTREAM'
  ).length;

  const openKnown =
    metrics.unresolvedIncidents !== null || result !== null;

  let openDescription = null;

  if (openKeys.size > 0) {
    openDescription = downstreamOpen > 0
      ? `${downstreamOpen} waiting on this change`
      : [...openKeys].slice(0, 2).join(', ');
  } else if (pending) {
    openDescription = 'Checking incident history…';
  } else if (!openKnown) {
    openDescription = 'Incident data unavailable';
  }


  // Past failures: only records that existed before the change.

  let pastValue;

  let pastDescription;

  if (result) {
    pastValue = summary?.historicalRecords ?? summary?.priorFailures ?? 0;
    pastDescription = pastValue > 0
      ? `Highest risk: ${summary.historicalRisk}`
      : 'None found for this kind of change';
  } else if (pending) {
    pastValue = null;
    pastDescription = 'Analysing history…';
  } else {
    pastValue = metrics.historicalMatches;
    pastDescription = metrics.historicalMatches !== null
      ? 'Unranked search matches'
      : 'History unavailable';
  }


  return [
    {
      id: 'blockers',
      label: 'Direct blockers',
      value: metrics.directBlockers,
      tone:
        metrics.unresolvedBlockers > 0
          ? 'danger'
          : metrics.unknownBlockers > 0
            ? 'warning'
            : 'neutral',
      description: [
        metrics.directBlockers === 0
          ? 'Nothing blocks this change'
          : metrics.unresolvedBlockers > 0
            ? `${metrics.unresolvedBlockers} unresolved`
            : 'All resolved',
        // Transitive blockers come from M1 (null without it).
        metrics.transitiveBlockers > 0
          ? `${metrics.transitiveBlockers} open transitive`
          : null
      ].filter(Boolean).join(' · ')
    },
    {
      id: 'services',
      label: 'Critical services',
      value: metrics.criticalServices,
      tone: metrics.criticalServices > 0 ? 'warning' : 'neutral',
      description:
        metrics.criticalServices === null
          ? 'Service data unavailable'
          : metrics.criticalServices === 0
            ? 'No tier-1 services affected'
            : 'Tier-1 services affected'
    },
    {
      id: 'open-issues',
      label: 'Open incidents & bugs',
      value: openKnown ? openKeys.size : null,
      tone: openKeys.size > 0
        ? (isRisk(summary?.relatedRisk, ['critical', 'high']) ? 'danger' : 'warning')
        : 'neutral',
      description: openDescription
    },
    {
      id: 'past-failures',
      label: 'Past failures',
      value: pastValue,
      tone: result && isRisk(summary?.historicalRisk, ['critical', 'high'])
        ? 'danger'
        : result && summary?.historicalRisk === 'medium'
          ? 'warning'
          : 'neutral',
      description: pastDescription
    }
  ];

}


/**
 * Key findings: M0 findings plus M2 findings, de-duplicated by issue and
 * ordered by tone.
 */
function buildFindings({ overview, incidentMemory }) {

  const m2Findings = selectIncidentMemoryFindings(
    incidentMemory?.status === 'ready' ? incidentMemory.result : null
  );

  if (m2Findings.length === 0) {
    return overview.findings;
  }

  // An issue M2 already explains (with more context) is not repeated as a
  // plain M0 incident row.

  const explained = new Set(m2Findings.flatMap(findingIssueKeys));

  const m0Findings = overview.findings.filter(finding =>
    finding.id !== 'historical-matches' &&
    !(finding.type === 'incident' && (finding.evidence || []).some(key => explained.has(key)))
  );

  return [...m0Findings, ...m2Findings].sort((a, b) =>
    (TONE_ORDER[a.severity] ?? 3) - (TONE_ORDER[b.severity] ?? 3) ||
    (RISK_ORDER.indexOf(a.riskLevel) - RISK_ORDER.indexOf(b.riskLevel))
  );

}


export function buildOverviewModel(overview, incidentMemory, releaseConfidence = null) {

  const result =
    incidentMemory?.status === 'ready' ? incidentMemory.result : null;

  const openRecords = openConnectedRecords(result);

  return {
    assessment: buildAssessment({ overview, incidentMemory, openRecords, releaseConfidence }),
    metrics: buildMetrics({ overview, incidentMemory, openRecords }),
    findings: buildFindings({ overview, incidentMemory })
  };

}
