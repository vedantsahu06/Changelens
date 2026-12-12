import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectReleaseOverlay,
  selectReleaseOverview,
  selectUnmappedConditions
} from '../../utils/releaseConfidenceSelectors';


/**
 * Graph tab view for M5 — Release Confidence ("Release Readiness").
 *
 * Highlights the entities that still carry an open release condition and
 * the impact and history paths that connect them to the change. Each
 * entity is labelled with its most serious gate. All conclusions come
 * from the M5 module result; this component only presents them.
 */
export default function ReleaseView({ graph, releaseConfidence }) {

  const overlay = useMemo(
    () => selectReleaseOverlay(releaseConfidence?.result),
    [releaseConfidence]
  );

  const model = useMemo(
    () => selectReleaseOverview(releaseConfidence, 3),
    [releaseConfidence]
  );

  const unmapped = useMemo(
    () => selectUnmappedConditions(releaseConfidence?.result, graph),
    [releaseConfidence, graph]
  );


  if (releaseConfidence?.status !== 'ready') {

    return (

      <div className="cl-graph-empty">

        <span className="cl-graph-module-label">M5</span>

        <h3>Release Readiness</h3>

        <p>
          {releaseConfidence?.status === 'loading' || releaseConfidence?.status === 'idle'
            ? 'Assessing release readiness for this change.'
            : releaseConfidence?.error || 'Release readiness is unavailable for the current snapshot.'}
        </p>

      </div>

    );

  }


  const severityClass = {
    danger: 'high',
    warning: 'medium',
    success: 'low',
    neutral: 'unknown'
  }[model.tone] || 'unknown';


  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">

        <div className={`cl-stat cl-br-severity--${severityClass}`}>
          <span>Verdict</span>
          <strong>{model.verdictLabel}</strong>
        </div>

        <div className="cl-stat" title={model.scoreMeaning}>
          <span>Readiness</span>
          <strong>{model.score}/100</strong>
        </div>

        <div className="cl-stat">
          <span>Blocking</span>
          <strong>{model.counts.blockers}</strong>
        </div>

        <div className="cl-stat">
          <span>Not verified</span>
          <strong>{model.counts.unverified}</strong>
        </div>

      </div>


      {model.conditions.length > 0 && (

        <p className="cl-br-note">
          Still open: {model.conditions.map(condition => condition.title).join(' · ')}
        </p>

      )}


      {unmapped.length > 0 && (

        <div className="cl-br-note">

          Not on the graph (no matching entity):

          <ul className="cl-release-unmapped">
            {unmapped.map(condition => (
              <li key={condition.id}>{condition.title} · {condition.gateLabel}</li>
            ))}
          </ul>

        </div>

      )}


      {graph && overlay && overlay.highlightedNodeIds.length > 1 ? (

        <ContextGraph
          graph={graph}
          overlay={overlay}
          eyebrow="M5 · Release confidence"
          title="Remaining risk"
          description={
            'Highlighted entities still carry an open release condition. One entity ' +
            'can carry several (for example a past failure with several failure modes); ' +
            'the badge shows the most serious one and how many. Cleared conditions are ' +
            'not shown. Open the Evidence tab for every condition.'
          }
          canvasLabel="RELEASE VIEW"
        />

      ) : (

        <div className="cl-graph-empty">

          <span className="cl-graph-module-label">M5</span>

          <h3>Release Readiness</h3>

          <p>
            {model.counts.blockers + model.counts.warnings + model.counts.unverified + model.counts.advisories === 0
              ? 'No open release conditions remain, so there is no remaining risk to map.'
              : 'The open conditions are not tied to entities in the context graph (for example governance that could not be checked). See the Evidence tab.'}
          </p>

        </div>

      )}

    </div>

  );

}
