import React from 'react';


/**
 * Overview heading. The title, description and tone are computed by
 * buildOverviewModel (utils/overviewModel.js) from both M0 context and the
 * M1 Blast Radius and M2 Incident Memory results, so the heading always
 * agrees with the tiles and key findings below it. impactLine states the
 * M1 blast radius severity (and whether it rests on partial context).
 */
export default function ChangeAssessment({
  assessment
}) {

  const {
    title,
    description,
    impactLine,
    tone = 'neutral'
  } = assessment || {};


  return (

    <section className="cl-assessment">

      <span className="cl-section-eyebrow">

        CHANGE ASSESSMENT

      </span>

      <h2 className={`cl-assessment-title cl-tone-${tone}`}>

        {title}

      </h2>

      {description && (

        <p className="cl-assessment-description">

          {description}

        </p>

      )}

      {impactLine && (

        <p className="cl-assessment-description">

          {impactLine}

        </p>

      )}

    </section>

  );

}
