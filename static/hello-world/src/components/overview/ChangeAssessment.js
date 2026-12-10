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

  } else if (metrics.unknownBlockers > 0) {

    title = 'Blocker status unverified';

    description =
      'Some blocking dependencies have incomplete status information.';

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

    </section>

  );

}