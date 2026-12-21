import React, { useMemo } from 'react';

import MetricCard from './MetricCard';

import ChangeAssessment from './ChangeAssessment';

import KeyFindings from './KeyFindings';

import RecommendedMitigations from './RecommendedMitigations';

import ReleaseConfidence from './ReleaseConfidence';

import MitigationPlanCard from '../mitigation/MitigationPlanCard';

import VerificationCard from '../verification/VerificationCard';

import KnowledgeRetentionCard from '../knowledge/KnowledgeRetentionCard';

import CodeIntelligenceConnectionCard from '../code/CodeIntelligenceConnectionCard';

import {
  selectOverview
} from '../../utils/contextSelectors';

import {
  buildOverviewModel
} from '../../utils/overviewModel';

import {
  selectRemediationOverview
} from '../../utils/remediationSelectors';

import {
  selectReleaseOverview
} from '../../utils/releaseConfidenceSelectors';

import '../../styles/overview.css';


export default function OverviewTab({
  snapshot,
  incidentMemory,
  remediation,
  releaseConfidence,
  mitigation,
  verification,
  knowledge,
  onAnalysisChanged,
  onContextChanged,
  onTabChange,
  onExploreEvidence
}) {

  const overview = useMemo(
    () => selectOverview(snapshot),
    [snapshot]
  );

  const { metrics } = overview;


  // Heading, tiles and findings are derived together from M0 context and
  // the M2 Incident Memory result, and the heading is reconciled with the
  // M5 release verdict, so they can never contradict each other (see
  // utils/overviewModel.js).

  const model = useMemo(
    () => buildOverviewModel(overview, incidentMemory, releaseConfidence),
    [overview, incidentMemory, releaseConfidence]
  );


  // M5 — release readiness verdict.

  const release = useMemo(
    () => selectReleaseOverview(releaseConfidence),
    [releaseConfidence]
  );


  // M4 — prioritised mitigation actions.

  const mitigations = useMemo(
    () => selectRemediationOverview(remediation),
    [remediation]
  );


  function openPlan(evidenceIds = []) {

    onExploreEvidence?.({
      categoryId: 'remediation',
      evidenceIds
    });

  }


  function openAssessment(evidenceIds = []) {

    onExploreEvidence?.({
      categoryId: 'release',
      evidenceIds
    });

  }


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
        assessment={model.assessment}
      />


      <ReleaseConfidence

        model={release}

        onExplore={condition => openAssessment(condition.evidence)}

        onOpenAssessment={() => openAssessment()}

      />


      <div className="cl-metric-grid">

        {model.metrics.map(metric => (

          <MetricCard
            key={metric.id}
            label={metric.label}
            value={metric.value}
            tone={metric.tone}
            description={metric.description}
          />

        ))}

      </div>


      <KeyFindings

        findings={model.findings}

        onExplore={exploreFinding}

      />


      <RecommendedMitigations

        model={mitigations}

        onExplore={action => openPlan(action.evidence)}

        onOpenPlan={() => openPlan()}

      />


      {/* S1 — review and approve the plan, then track it in Jira. */}

      <MitigationPlanCard

        mitigation={mitigation}

        remediation={remediation}

        onChanged={onAnalysisChanged}

        onOpenEvidence={() => onExploreEvidence?.({ categoryId: 'mitigation', evidenceIds: [] })}

      />


      {/* S2 — verify the outcome of the finished plan work, with proof. */}

      <VerificationCard

        verification={verification}

        mitigation={mitigation}

        onChanged={onAnalysisChanged}

        onOpenEvidence={() => onExploreEvidence?.({ categoryId: 'verification', evidenceIds: [] })}

      />


      {/* S3 — retain verified outcomes and post-release lessons. */}

      <KnowledgeRetentionCard

        knowledge={knowledge}

        mitigation={mitigation}

        onChanged={onAnalysisChanged}

        onOpenEvidence={() => onExploreEvidence?.({ categoryId: 'knowledge', evidenceIds: [] })}

      />


      {/* M0 subsystem �?" optional read-only Bitbucket code intelligence. */}

      <CodeIntelligenceConnectionCard

        snapshot={snapshot}

        onContextChanged={onContextChanged}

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

            {/* Data sources M0 queried (Jira, Confluence, ...), not the
                Evidence tab's sections, which also include analyses. */}
            {metrics.collectedSources} of {' '}
            {metrics.totalSources} data sources collected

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