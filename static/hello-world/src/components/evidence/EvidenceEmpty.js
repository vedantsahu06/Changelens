import React from 'react';

export default function EvidenceEmpty({
  title = 'No records available',
  description,
  status
}) {

  return (

    <div className="cl-evidence-empty">

      <strong>{title}</strong>

      {status && (

        <span>

          Collection status: {status}

        </span>

      )}

      {description && (

        <p>{description}</p>

      )}

    </div>

  );

}