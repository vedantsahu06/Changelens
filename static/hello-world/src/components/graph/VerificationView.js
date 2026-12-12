import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectVerification,
  selectVerificationOverlay
} from '../../utils/verificationSelectors';


/**
 * Graph tab view for S2 — Verification Engine ("Verification Map"):
 * entities carrying a risk, coloured by whether the risk is verified,
 * awaiting verification, failed, unresolved or accepted.
 */
export default function VerificationView({ graph, verification, mitigation }) {

  const model = useMemo(() => selectVerification(verification, mitigation), [verification, mitigation]);

  const overlay = useMemo(
    () => (model.status === 'active' ? selectVerificationOverlay(verification?.result) : null),
    [model.status, verification]
  );

  if (model.status !== 'active' || !graph || !overlay) {
    return (
      <div className="cl-graph-empty">
        <span className="cl-graph-module-label">S2</span>
        <h3>Verification Map</h3>
        <p>
          {model.status === 'active'
            ? 'The risks in the approved plan are not linked to entities in the context graph.'
            : model.message}
        </p>
      </div>
    );
  }

  const count = status => model.risks.filter(risk => risk.status === status).length;

  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">
        <div className="cl-stat"><span>Actions verified</span><strong>{model.verified}/{model.total}</strong></div>
        <div className="cl-stat"><span>Risks verified</span><strong>{count('verified')}/{model.risks.length}</strong></div>
        <div className={`cl-stat ${count('reassess') ? 'cl-stat--danger' : ''}`}><span>Failed</span><strong>{count('reassess')}</strong></div>
        <div className={`cl-stat ${count('unresolved') + count('accepted') ? 'cl-stat--danger' : ''}`}><span>Unresolved</span><strong>{count('unresolved') + count('accepted')}</strong></div>
      </div>

      <ContextGraph
        graph={graph}
        overlay={overlay}
        eyebrow="S2 · Verification engine"
        title="Verified and unresolved risks"
        description="Green entities carry only verified risks. Others show what is still awaiting verification, failed, unresolved or accepted without mitigation."
        canvasLabel="VERIFICATION MAP"
      />

    </div>

  );

}
