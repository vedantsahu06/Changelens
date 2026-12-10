import React from 'react';

export default function EvidenceField({
  label,
  value,
  fallback = 'Unavailable'
}) {

  let displayValue = value;

  if (Array.isArray(value)) {

    displayValue = value.length
      ? value.join(', ')
      : 'None';

  } else if (typeof value === 'boolean') {

    displayValue = value ? 'Yes' : 'No';

  } else if (
    value === null ||
    value === undefined ||
    value === ''
  ) {

    displayValue = fallback;

  } else if (typeof value === 'object') {

    displayValue = JSON.stringify(value);

  }

  return (

    <div className="cl-evidence-field">

      <span className="cl-evidence-field-label">

        {label}

      </span>

      <span className="cl-evidence-field-value">

        {displayValue}

      </span>

    </div>

  );

}