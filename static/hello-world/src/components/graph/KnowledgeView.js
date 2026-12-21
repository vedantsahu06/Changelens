import React, { useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectKnowledge,
  selectKnowledgeOverlay
} from '../../utils/knowledgeSelectors';


/**
 * Graph tab view for S3 — Knowledge Retention ("Knowledge Retention"):
 * entities whose risks are covered by verified outcomes, coloured by
 * whether those outcomes are retained for future changes, plus retained
 * outcomes from earlier changes whose source issue is in this graph.
 */
export default function KnowledgeView({ graph, knowledge, mitigation }) {

  const model = useMemo(
    () => selectKnowledge(knowledge, mitigation),
    [knowledge, mitigation]
  );

  const overlay = useMemo(
    () => (model.status === 'active' ? selectKnowledgeOverlay(knowledge?.result) : null),
    [model.status, knowledge]
  );

  if (model.status !== 'active' || !graph || !overlay) {
    return (
      <div className="cl-graph-empty">
        <span className="cl-graph-module-label">S3</span>
        <h3>Knowledge Retention</h3>
        <p>
          {model.status === 'active'
            ? 'Verified outcomes are not linked to entities in the context graph yet.'
            : model.message}
        </p>
      </div>
    );
  }

  return (

    <div className="cl-blast-radius">

      <div className="cl-graph-stats cl-br-summary">
        <div className="cl-stat"><span>Verified outcomes</span><strong>{model.verified}</strong></div>
        <div className="cl-stat"><span>Retained</span><strong>{model.retainedCount}/{model.verified}</strong></div>
        <div className={`cl-stat ${model.awaiting ? 'cl-stat--warning' : ''}`}><span>Awaiting sign-off</span><strong>{model.awaiting}</strong></div>
        <div className={`cl-stat ${model.needsReviewCount ? 'cl-stat--danger' : ''}`}><span>Need review</span><strong>{model.needsReviewCount}</strong></div>
        <div className="cl-stat"><span>Shared, relevant</span><strong>{model.relevantSharedCount}/{model.sharedCount}</strong></div>
      </div>

      <ContextGraph
        graph={graph}
        overlay={overlay}
        eyebrow="S3 · Knowledge retention"
        title="Retained verified knowledge"
        description="Highlighted entities carry risks covered by verified outcomes. Green outcomes are retained for future changes; other states still need a person's sign-off or review. Retained outcomes from earlier changes appear only when their source issue is already in this graph."
        canvasLabel="KNOWLEDGE RETENTION"
      />

    </div>

  );

}
