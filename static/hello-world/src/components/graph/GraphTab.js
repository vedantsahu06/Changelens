import React, { useState } from 'react';

import ContextGraph from './ContextGraph';

import BlastRadiusView from './BlastRadiusView';


// Analytical views backed by an implemented module. Other views remain
// placeholders until their module is integrated.
const AVAILABLE_MODES = new Set([
  'context',
  'blast-radius'
]);


const GRAPH_MODES = [
  {
    id: 'context',
    label: 'Context Map',
    module: 'M0',
    description:
      'Explore connected engineering entities and relationships.'
  },
  {
    id: 'blast-radius',
    label: 'Blast Radius',
    module: 'M1',
    description:
      'Explore affected entities and impact propagation paths.'
  },
  {
    id: 'incident-history',
    label: 'Incident History',
    module: 'M2',
    description:
      'Explore historical incidents and recurring failure patterns.'
  },
  {
    id: 'governance',
    label: 'Risk & Governance',
    module: 'M3',
    description:
      'Explore governance requirements and unresolved dependencies.'
  },
  {
    id: 'mitigation',
    label: 'Mitigation Map',
    module: 'M4 / S1',
    description:
      'Explore risks and their associated mitigation actions.'
  },
  {
    id: 'verification',
    label: 'Verification Map',
    module: 'S2 / M5',
    description:
      'Explore verified outcomes and remaining risks.'
  }
];


export default function GraphTab({ snapshot }) {

  const [activeMode, setActiveMode] =
    useState('context');

  const graph = snapshot?.graph;

  const selectedMode = GRAPH_MODES.find(
    mode => mode.id === activeMode
  );


  return (

    <div className="cl-graph-tab">

      <div className="cl-graph-tab-header">

        <div>

          <h3>Engineering graph</h3>

          <p>{selectedMode.description}</p>

        </div>

      </div>


      <div className="cl-graph-mode-selector">

        <label htmlFor="cl-graph-mode">
          Analytical view
        </label>

        <select
          id="cl-graph-mode"
          value={activeMode}
          onChange={event =>
            setActiveMode(event.target.value)
          }
        >

          {GRAPH_MODES.map(mode => (

            <option
              key={mode.id}
              value={mode.id}
            >

              {mode.label}

              {AVAILABLE_MODES.has(mode.id)
                ? ''
                : ' — Coming soon'}

            </option>

          ))}

        </select>

      </div>


      {activeMode === 'blast-radius' ? (

        <BlastRadiusView snapshot={snapshot} />

      ) : activeMode === 'context' ? (

        graph ? (

          <ContextGraph graph={graph} />

        ) : (

          <div className="cl-graph-empty">

            <h3>No graph available</h3>

            <p>
              Discover engineering context
              to generate the context map.
            </p>

          </div>

        )

      ) : (

        <div className="cl-graph-empty">

          <span className="cl-graph-module-label">

            {selectedMode.module}

          </span>

          <h3>{selectedMode.label}</h3>

          <p>
            This analytical view will become
            available when its corresponding
            backend module is integrated.
          </p>

          <button
            type="button"
            className="cl-primary-button"
            onClick={() =>
              setActiveMode('context')
            }
          >

            Return to Context Map

          </button>

        </div>

      )}

    </div>

  );

}