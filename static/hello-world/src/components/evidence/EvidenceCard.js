import React from 'react';

export default function EvidenceCard({
  title,
  subtitle,
  tone = 'neutral',
  children
}) {

  return (

    <article
      className={
        `cl-evidence-card cl-evidence-card-${tone}`
      }
    >

      {title && (

        <h4 className="cl-evidence-card-title">

          {title}

        </h4>

      )}

      {subtitle && (

        <p className="cl-evidence-card-subtitle">

          {subtitle}

        </p>

      )}

      <div className="cl-evidence-card-body">

        {children}

      </div>

    </article>

  );

}