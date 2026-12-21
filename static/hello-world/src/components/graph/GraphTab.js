import React, { useState, useMemo } from 'react';

import ContextGraph from './ContextGraph';

import {
  selectIncidentHistoryGraph,
  applyRecordClasses
} from '../../utils/incidentMemorySelectors';

import BlastRadiusView from './BlastRadiusView';

import MitigationView from './MitigationView';

import ReleaseView from './ReleaseView';

import MitigationTrackerView from './MitigationTrackerView';

import VerificationView from './VerificationView';

import KnowledgeView from './KnowledgeView';

import GovernanceGraphView from './GovernanceGraphView';


// Every analytical view backed by a registered ChangeLens module: M0
// context, M1 Blast Radius, M2 Incident History, M3 Risk & Governance,
// M4 Mitigation Map, M5 Release Readiness, S1 Mitigation Tracker, S2
// Verification Map and S3 Knowledge Retention.
const AVAILABLE_MODES = new Set([
  'context',
  'blast-radius',
  'incident-history',
  'governance',
  'mitigation',
  'mitigation-tracker',
  'release',
  'verification',
  'knowledge'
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
      'Explore past incidents, related bugs and recurring failure patterns around this change.'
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
    module: 'M4',
    description:
      'Explore the risks of this change and the mitigation actions planned for them.'
  },
  {
    id: 'mitigation-tracker',
    label: 'Mitigation Tracker',
    module: 'S1',
    description:
      'Explore how far the approved mitigation plan is for each risk of this change.'
  },
  {
    id: 'release',
    label: 'Release Readiness',
    module: 'M5',
    description:
      'Explore the remaining risk and unresolved dependency paths that stand between this change and release.'
  },
  {
    id: 'verification',
    label: 'Verification Map',
    module: 'S2',
    description:
      'Explore which risks are verified and which are still unresolved.'
  },
  {
    id: 'knowledge',
    label: 'Knowledge Retention',
    module: 'S3',
    description:
      'Explore which verified outcomes are retained for future changes and how retained historical knowledge connects to this change.'
  }
];


export default function GraphTab({
  snapshot,
  incidentMemory,
  governance,
  remediation,
  releaseConfidence,
  mitigation,
  verification,
  knowledge
}) {

  const [activeMode, setActiveMode] =
    useState('context');

  // Both views use M2's classification for labels, so a record raised
  // after the change is never shown as a "past issue".
  const graph = useMemo(
    () => applyRecordClasses(snapshot?.graph, incidentMemory?.result),
    [snapshot, incidentMemory]
  );

  const selectedMode = GRAPH_MODES.find(
    mode => mode.id === activeMode
  );


  // M2 — Incident History view built from the M2 graph overlay.

  const incidentGraph = useMemo(
    () => selectIncidentHistoryGraph(
      graph,
      incidentMemory?.result
    ),
    [graph, incidentMemory]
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

      ) : activeMode === 'governance' ? (

        <GovernanceGraphView graph={graph} governance={governance} />

      ) : activeMode === 'mitigation' ? (

        <MitigationView graph={graph} remediation={remediation} />

      ) : activeMode === 'mitigation-tracker' ? (

        <MitigationTrackerView graph={graph} mitigation={mitigation} remediation={remediation} />

      ) : activeMode === 'verification' ? (

        <VerificationView graph={graph} verification={verification} mitigation={mitigation} />

      ) : activeMode === 'knowledge' ? (

        <KnowledgeView graph={graph} knowledge={knowledge} mitigation={mitigation} />

      ) : activeMode === 'release' ? (

        <ReleaseView graph={graph} releaseConfidence={releaseConfidence} />

      ) : activeMode === 'incident-history' ? (

        incidentGraph ? (

          <ContextGraph
            key="incident-history"
            graph={incidentGraph}
          />

        ) : (

          <div className="cl-graph-empty">

            <span className="cl-graph-module-label">
              M2
            </span>

            <h3>Incident History</h3>

            <p>
              {incidentMemory?.status === 'loading'
                ? 'Analysing historical incidents for this change.'
                : incidentMemory?.status === 'ready'
                  ? 'No historical records connected to this change were found in the collected context.'
                  : incidentMemory?.error ||
                    'Incident Memory analysis is unavailable for the current snapshot.'}
            </p>

          </div>

        )

      ) : activeMode === 'context' ? (

        graph ? (

          <ContextGraph
            key="context"
            graph={graph}
          />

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