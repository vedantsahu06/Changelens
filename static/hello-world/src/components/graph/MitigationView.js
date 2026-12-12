import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectMitigationOverlay,
  selectRemediationOverview
} from '../../utils/remediationSelectors';


/**
 * Graph tab view for M4 — Remediation Intelligence ("Mitigation Map").
 *
 * Highlights the entities that carry an open risk and labels each with
 * the number of mitigation actions planned for it. All conclusions come
 * from the M4 module result; this component only presents them.
 */
export default function MitigationView({ graph, remediation }) {

  const overlay = useMemo(
    () => selectMitigationOverlay(remediation?.result),
    [remediation]
  );

  const model = useMemo(
    () => selectRemediationOverview(remediation, 3),
    [remediation]
  );


  if (remediation?.status !== 'ready') {

    return (

      <div className="cl-graph-empty">

        <span className="cl-graph-module-label">M4</span>

        <h3>Mitigation Map</h3>

        <p>
          {remediation?.status === 'loading' || remediation?.status === 'idle'
            ? 'Planning mitigations for this change.'
            : remediation?.error || 'Remediation planning is unavailable for the current snapshot.'}
        </p>

      </div>

    );

  }


  if (!graph || !overlay) {

    return (

      <div className="cl-graph-empty">

        <span className="cl-graph-module-label">M4</span>

        <h3>Mitigation Map</h3>

        <p>
          {model.counts.risks === 0
            ? 'No risks needing mitigation were found, so there is nothing to map.'
            : 'The risks in the plan are not linked to entities in the context graph.'}
        </p>

      </div>

    );

  }


  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">

        <div className={`cl-stat cl-br-severity--${model.residualRisk === 'none-detected' ? 'low' : model.residualRisk}`}>
          <span>Remaining risk</span>
          <strong>{model.residualRiskLabel}</strong>
        </div>

        <div className="cl-stat">
          <span>Must do before release</span>
          <strong>{model.counts.mustDo}</strong>
        </div>

        <div className="cl-stat">
          <span>Open actions</span>
          <strong>{model.counts.open}</strong>
        </div>

        <div className="cl-stat">
          <span>Risks mapped</span>
          <strong>{model.counts.risks}</strong>
        </div>

      </div>


      {model.actions.length > 0 && (

        <p className="cl-br-note">
          Start with: {model.actions.map(action => action.title).join(' · ')}
        </p>

      )}


      <ContextGraph
        graph={graph}
        overlay={overlay}
        eyebrow="M4 · Remediation intelligence"
        title="Mitigation map"
        description={
          'Highlighted entities carry a risk that the plan mitigates; the ' +
          'badge shows its risks and the actions aimed at them. Open the Evidence tab ' +
          'for the full plan.'
        }
        canvasLabel="MITIGATION VIEW"
      />

    </div>

  );

}
