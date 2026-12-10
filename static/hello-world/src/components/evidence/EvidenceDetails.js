import React from 'react';

export default function EvidenceDetails({
  title,
  text,
  data,
  children
}) {

  return (

    <details className="cl-evidence-details">

      <summary>{title}</summary>

      <div className="cl-evidence-details-body">

        {text != null && (

          <p className="cl-evidence-text">

            {text || 'No content available.'}

          </p>

        )}

        {data !== undefined && (

          <pre className="cl-evidence-json">

            {JSON.stringify(data, null, 2)}

          </pre>

        )}

        {children}

      </div>

    </details>

  );

}