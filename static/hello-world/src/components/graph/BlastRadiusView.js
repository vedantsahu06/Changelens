import React from 'react';

import ContextGraph from './ContextGraph';


// Module statuses that carry a usable result.
const USABLE_STATUSES = new Set(['completed', 'partial']);

const STATUS_MESSAGES = {
  failed: 'Blast radius analysis failed for this snapshot.',
  not_executed: 'Blast radius analysis was not executed for this snapshot.',
  not_implemented: 'Blast radius analysis is not available.'
};


/**
 * Graph tab view for M1 (Blast Radius).
 *
 * Shows the M1 summary, any limitations of the analysis, and the context
 * graph with the M1 overlay applied. All conclusions come from the M1
 * module result; this component only presents them.
 */
export default function BlastRadiusView({ snapshot }) {

  const graph = snapshot?.graph;

  const result = snapshot?.analysis?.modules?.M1;


  if (!result) {

    return (

      <div className="cl-graph-empty">

        <h3>Blast radius unavailable</h3>

        <p>
          This snapshot does not include a blast radius analysis.
          Refresh the engineering context to run it.
        </p>

      </div>

    );

  }


  if (!USABLE_STATUSES.has(result.status)) {

    return (

      <div className="cl-graph-empty">

        <h3>Blast radius unavailable</h3>

        <p>
          {STATUS_MESSAGES[result.status] ||
            'Blast radius analysis is unavailable.'}
        </p>

        {(result.limitations || []).map(limitation => (

          <p key={limitation.id}>
            {limitation.message}
          </p>

        ))}

      </div>

    );

  }


  if (!graph) {

    return (

      <div className="cl-graph-empty">

        <h3>No graph available</h3>

        <p>
          Discover engineering context to generate the context map.
        </p>

      </div>

    );

  }


  const { summary, limitations = [] } = result;

  const openCount = counts =>
    counts.unresolved + counts.unknown;

  const openDependents =
    openCount(summary.dependents.direct) +
    openCount(summary.dependents.transitive);

  const serviceCount =
    summary.services.inferred +
    summary.services.potential;


  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">

        <div
          className={
            `cl-stat cl-br-severity--${summary.impactSeverity}`
          }
        >
          <span>Impact severity</span>
          <strong>{summary.impactSeverity}</strong>
        </div>

        <div className="cl-stat">
          <span>Open blockers (direct / transitive)</span>
          <strong>
            {openCount(summary.blockers.direct)}
            {' / '}
            {openCount(summary.blockers.transitive)}
          </strong>
        </div>

        <div className="cl-stat">
          <span>Open dependent work</span>
          <strong>{openDependents}</strong>
        </div>

        <div className="cl-stat">
          <span>Services in radius</span>
          <strong>{serviceCount}</strong>
        </div>

      </div>


      {summary.unknownFactors > 0 && (

        <p className="cl-br-note">
          {summary.unknownFactors} factor(s) could not be verified
          and are shown as unknown. Treat them as unresolved until
          confirmed.
        </p>

      )}


      {limitations.length > 0 && (

        <details className="cl-br-limitations">

          <summary>
            Partial analysis: {limitations.length} limitation(s)
          </summary>

          <ul>
            {limitations.map(limitation => (
              <li key={limitation.id}>
                {limitation.message}
              </li>
            ))}
          </ul>

        </details>

      )}


      <ContextGraph
        graph={graph}
        overlay={result.graphOverlay}
        eyebrow="M1 · Blast radius analysis"
        title="Blast radius"
        description={
          'Highlighted entities and paths could be affected by this ' +
          'change. Explicit = Jira link, inferred = through incidents, ' +
          'potential = label match or service dependency.'
        }
        canvasLabel="BLAST RADIUS VIEW"
      />

    </div>

  );

}
