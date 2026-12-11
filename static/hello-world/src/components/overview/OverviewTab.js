import React, { useMemo } from 'react';

import MetricCard from './MetricCard';

import ChangeAssessment from './ChangeAssessment';

import KeyFindings from './KeyFindings';

import {
  selectOverview
} from '../../utils/contextSelectors';

import '../../styles/overview.css';


export default function OverviewTab({
  snapshot,
  onTabChange,
  onExploreEvidence
}) {

  const overview = useMemo(
    () => selectOverview(snapshot),
    [snapshot]
  );

  const { metrics } = overview;


function exploreFinding(finding) {

  if (
    finding.destination === 'evidence' &&
    onExploreEvidence
  ) {

    onExploreEvidence({

      categoryId:
        finding.evidenceCategory,

      evidenceIds:
        finding.evidence || []

    });

    return;

  }

  onTabChange?.(
    finding.destination || 'evidence'
  );

}


  return (

    <div className="cl-overview">

      <ChangeAssessment
        overview={overview}
      />


      <div className="cl-metric-grid">

        <MetricCard

          label="Direct blockers"

          value={metrics.directBlockers}

          description={
            metrics.transitiveBlockers != null
              ? `${metrics.transitiveBlockers} open transitive`
              : undefined
          }

          tone={
            metrics.unresolvedBlockers > 0
              ? 'danger'
              : metrics.unknownBlockers > 0
                ? 'warning'
                : 'neutral'
          }

        />


        <MetricCard

          label="Critical services associated"

          value={metrics.criticalServices}

        />


        <MetricCard

          label="Unresolved incidents"

          value={metrics.unresolvedIncidents}

          tone={
            metrics.unresolvedIncidents > 0
              ? 'warning'
              : 'neutral'
          }

        />


        <MetricCard

          label="Historical matches"

          value={metrics.historicalMatches}

        />

      </div>


      <KeyFindings

        findings={overview.findings}

        onExplore={exploreFinding}

      />


      <button

        type="button"

        className="cl-ask-button"

        onClick={() =>
          onTabChange?.('assistant')
        }

      >

        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >

          <path d="M12 2 14.5 9.5 22 12 14.5 14.5 12 22 9.5 14.5 2 12 9.5 9.5Z" />

        </svg>

        Ask ChangeLens

      </button>


      <footer className="cl-overview-footer">

        {metrics.collectedSources != null && (

          <span>

            {metrics.collectedSources} of {' '}
            {metrics.totalSources} context categories collected

          </span>

        )}

        {overview.graphIntegrity === 'passed' && (

          <span>

            Graph integrity verified

          </span>

        )}

      </footer>

    </div>

  );

}