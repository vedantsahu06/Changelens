import React from 'react';

export default function MetricCard({
  label,
  value,
  tone = 'neutral',
  description
}) {

  return (

    <div className="cl-metric-card">

      <span className="cl-metric-label">
        {label}
      </span>

      <strong
        className={`cl-metric-value cl-tone-${tone}`}
      >
        {value ?? '—'}
      </strong>

      {description && (

        <span className="cl-metric-description">
          {description}
        </span>

      )}

    </div>

  );

}