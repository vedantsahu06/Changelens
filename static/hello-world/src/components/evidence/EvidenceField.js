import React from 'react';

import {
  formatPrimitive,
  itemTitle
} from '../../utils/evidenceFormat';

export default function EvidenceField({
  label,
  value,
  fallback = 'Unavailable'
}) {

  let displayValue = value;

  if (Array.isArray(value)) {

    displayValue = value.length
      ? value
        .map(item => formatPrimitive(item) ?? itemTitle(item) ?? '—')
        .join(', ')
      : 'None';

  } else if (
    value === null ||
    value === undefined ||
    value === ''
  ) {

    displayValue = fallback;

  } else if (typeof value === 'object') {

    // Objects are summarised by their best title, never printed as JSON.
    displayValue = itemTitle(value) || fallback;

  } else {

    // Dates, booleans and enum values become readable text.
    displayValue = formatPrimitive(value) ?? fallback;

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