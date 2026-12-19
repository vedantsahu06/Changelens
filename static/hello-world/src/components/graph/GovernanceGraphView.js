import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectGovernanceGraphOverlay,
  selectUnmappedGovernanceObligations
} from '../../utils/governanceSelectors';


/**
 * Graph tab view for M3 — Change Governance ("Risk & Governance").
 *
 * Highlights entities referenced by open governance obligations. Verified
 * and waived obligations are not highlighted; open obligations without a
 * graph entity are listed below the map support text so they stay visible.
 */
export default function GovernanceGraphView({ graph, governance }) {

  const result = governance?.status === 'ready' ? governance.result : null;

  const overlay = useMemo(
    () => selectGovernanceGraphOverlay(result, graph),
    [result, graph]
  );

  const unmapped = useMemo(
    () => selectUnmappedGovernanceObligations(result, graph),
    [result, graph]
  );


  if (governance?.status !== 'ready' || !result) {
    return (
      <div className="cl-graph-empty">
        <span className="cl-graph-module-label">M3</span>
        <h3>Risk & Governance</h3>
        <p>
          {governance?.status === 'loading' || governance?.status === 'idle'
            ? 'Evaluating governance requirements for this change.'
            : governance?.error || 'Governance evaluation is unavailable for the current snapshot.'}
        </p>
      </div>
    );
  }

  const summary = result.summary || {};


  return (
    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">
        <div className={`cl-stat ${summary.openCritical ? 'cl-stat--danger' : summary.open ? 'cl-stat--warning' : ''}`}>
          <span>Open obligations</span>
          <strong>{summary.open ?? 0}</strong>
        </div>
        <div className="cl-stat">
          <span>Verified</span>
          <strong>{summary.verified ?? 0}</strong>
        </div>
        <div className="cl-stat">
          <span>Waived</span>
          <strong>{summary.waived ?? 0}</strong>
        </div>
        <div className="cl-stat">
          <span>Total</span>
          <strong>{summary.total ?? 0}</strong>
        </div>
      </div>


      {unmapped.length > 0 && (
        <div className="cl-br-note">
          Open obligations not on the graph (no matching entity):
          <ul className="cl-release-unmapped">
            {unmapped.map(obligation => (
              <li key={obligation.id}>
                {obligation.title} · {obligation.severityLabel} · {obligation.statusLabel}
              </li>
            ))}
          </ul>
        </div>
      )}


      {graph && overlay ? (
        <ContextGraph
          graph={graph}
          overlay={overlay}
          eyebrow="M3 · Change governance"
          title="Open governance requirements"
          description="Highlighted entities are referenced by open governance obligations. Verified and waived obligations are not highlighted. Open the Evidence tab for the full governance record."
          canvasLabel="GOVERNANCE VIEW"
        />
      ) : (
        <div className="cl-graph-empty">
          <span className="cl-graph-module-label">M3</span>
          <h3>Risk & Governance</h3>
          <p>
            {summary.open > 0
              ? 'The open governance obligations are not linked to entities in the context graph. See the Evidence tab.'
              : 'No open governance obligations remain, so there is nothing to map.'}
          </p>
        </div>
      )}

    </div>
  );
}
