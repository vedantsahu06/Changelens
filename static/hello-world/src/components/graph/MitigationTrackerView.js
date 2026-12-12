import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectMitigationStatusOverlay,
  selectMitigationTracker
} from '../../utils/mitigationSelectors';


/**
 * Graph tab view for S1 — Mitigation Management ("Mitigation Tracker").
 *
 * Highlights the entities that carry a risk and labels each with the
 * status of the approved plan's actions for it (done, in progress, not
 * tracked, overdue, accepted). All statuses come from the S1 result.
 */
export default function MitigationTrackerView({ graph, mitigation, remediation }) {

  const model = useMemo(
    () => selectMitigationTracker(mitigation, remediation),
    [mitigation, remediation]
  );

  const overlay = useMemo(
    () => (model.status === 'approved' ? selectMitigationStatusOverlay(mitigation?.result) : null),
    [model.status, mitigation]
  );


  if (model.status !== 'approved') {

    return (
      <div className="cl-graph-empty">
        <span className="cl-graph-module-label">S1</span>
        <h3>Mitigation Tracker</h3>
        <p>
          {model.status === 'not-approved'
            ? 'No mitigation plan has been approved yet. Approve the proposed plan on the Overview tab to track its actions here.'
            : model.message}
        </p>
      </div>
    );

  }


  if (!graph || !overlay) {

    return (
      <div className="cl-graph-empty">
        <span className="cl-graph-module-label">S1</span>
        <h3>Mitigation Tracker</h3>
        <p>The risks in the approved plan are not linked to entities in the context graph.</p>
      </div>
    );

  }


  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">

        <div className="cl-stat">
          <span>Plan</span>
          <strong>{model.stageLabel}</strong>
        </div>

        <div className="cl-stat">
          <span>Done</span>
          <strong>{model.progressDone}/{model.progressTotal}</strong>
        </div>

        <div className={`cl-stat ${model.chips.some(item => item.id === 'overdue') ? 'cl-stat--danger' : ''}`}>
          <span>Overdue</span>
          <strong>{model.items.filter(item => item.overdue).length}</strong>
        </div>

        <div className="cl-stat">
          <span>Not in Jira</span>
          <strong>{model.untrackedActionIds.length}</strong>
        </div>

      </div>

      <ContextGraph
        graph={graph}
        overlay={overlay}
        eyebrow="S1 · Mitigation management"
        title="Mitigation tracker"
        description={
          'Highlighted entities carry a risk from the approved plan; the badge shows ' +
          'how far its actions are. Done work still needs verification before release.'
        }
        canvasLabel="MITIGATION TRACKER"
      />

    </div>

  );

}
