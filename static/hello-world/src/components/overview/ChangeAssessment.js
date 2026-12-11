import React from 'react';

export default function ChangeAssessment({
  overview
}) {

  const {
    metrics,
    graphIntegrity,
    validationStatus
  } = overview;


  let title;

  let description;

  let tone = 'neutral';


  if (
    graphIntegrity === 'failed' ||
    validationStatus === 'invalid'
  ) {

    title = 'Context validation failed';

    description =
      'Engineering context contains integrity errors. Refresh before analysis.';

    tone = 'danger';

  } else if (metrics.unresolvedBlockers > 0) {

    title = 'Unresolved blockers';

    description =
      `${metrics.unresolvedBlockers} blocking work item(s) require attention.`;

    tone = 'danger';

  } else if (
    metrics.impactSeverity === 'high' ||
    metrics.impactSeverity === 'critical'
  ) {

    // Reached without unresolved direct blockers, so the high impact
    // comes from other blast radius findings (e.g. a critical service).

    title = 'High-impact change';

    description =
      'The blast radius includes high-severity impact. Review the affected services and dependent work.';

    tone = 'danger';

  } else if (metrics.unknownBlockers > 0) {

    title = 'Blocker status unverified';

    description =
      'Some blocking dependencies have incomplete status information.';

    tone = 'warning';

  } else if (metrics.transitiveBlockers > 0) {

    title = 'Transitive blockers identified';

    description =
      `${metrics.transitiveBlockers} upstream work item(s) indirectly gate this change.`;

    tone = 'warning';

  } else if (metrics.unresolvedIncidents > 0) {

    title = 'Operational concerns identified';

    description =
      'Related unresolved incidents require investigation.';

    tone = 'warning';

  } else {

    title = 'Context collected';

    description =
      'No unresolved direct blockers identified in the available context. Further analysis is required.';

  }


  // Blast radius line from M1. Partial coverage is stated explicitly so
  // missing data is never read as an absence of risk.

  const impactLine = metrics.impactSeverity
    ? `Blast radius impact: ${metrics.impactSeverity}` +
      (metrics.impactCoverage === 'partial'
        ? ' (based on partial context)'
        : '')
    : null;


  return (

    <section className="cl-assessment">

      <span className="cl-section-eyebrow">

        CHANGE ASSESSMENT

      </span>

      <h2 className={`cl-assessment-title cl-tone-${tone}`}>

        {title}

      </h2>

      <p className="cl-assessment-description">

        {description}

      </p>

      {impactLine && (

        <p className="cl-assessment-description">

          {impactLine}

        </p>

      )}

    </section>

  );

}