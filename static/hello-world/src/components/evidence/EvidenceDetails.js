import React from 'react';

import StructuredData from './StructuredData';


/**
 * Collapsible evidence section. `data` is rendered as readable fields and
 * item rows. `raw` (developer diagnostics only) keeps a JSON view.
 */
export default function EvidenceDetails({
  title,
  text,
  data,
  exclude,
  raw,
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

          <StructuredData data={data} exclude={exclude} />

        )}

        {raw !== undefined && (

          <pre className="cl-evidence-json">

            {JSON.stringify(raw, null, 2)}

          </pre>

        )}

        {children}

      </div>

    </details>

  );

}
