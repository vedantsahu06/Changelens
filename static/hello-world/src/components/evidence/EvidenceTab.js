import React, {
  useState,
  useMemo,
  useEffect
} from 'react';

import EvidenceSection from './EvidenceSection';
import EvidenceIcon from './EvidenceIcon';
import EvidenceEmpty from './EvidenceEmpty';

import EngineeringEvidence from './EngineeringEvidence';
import OperationalEvidence from './OperationalEvidence';
import InfrastructureEvidence from './InfrastructureEvidence';
import DevelopmentEvidence from './DevelopmentEvidence';
import CodeIntelligenceEvidence from './CodeIntelligenceEvidence';
import DocumentationEvidence from './DocumentationEvidence';
import HistoricalEvidence from './HistoricalEvidence';
import IncidentMemoryEvidence from './IncidentMemoryEvidence';
import RemediationEvidence from './RemediationEvidence';
import ReleaseConfidenceEvidence from './ReleaseConfidenceEvidence';
import MitigationEvidence from './MitigationEvidence';
import VerificationEvidence from './VerificationEvidence';
import KnowledgeRetentionEvidence from './KnowledgeRetentionEvidence';
import TechnicalDiagnostics from './TechnicalDiagnostics';

import GovernanceView from './governance/GovernanceView';

import {
  describeRemediation
} from '../../utils/remediationSelectors';

import {
  describeReleaseConfidence
} from '../../utils/releaseConfidenceSelectors';

import {
  describeMitigation
} from '../../utils/mitigationSelectors';

import {
  describeVerification
} from '../../utils/verificationSelectors';

import {
  describeKnowledge
} from '../../utils/knowledgeSelectors';

import '../../styles/evidence.css';


function formatCount(count, singular, plural) {

  if (count == null) {
    return 'Unavailable';
  }

  return `${count} ${
    count === 1 ? singular : plural
  }`;

}


const RISK_WORDS = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  informational: 'low',
  'none-detected': 'none found',
  unknown: 'unknown'
};


/**
 * Historical Knowledge subtitle. These are similar past issues found by
 * search; linked past failures are counted under Incident Memory, so the
 * two subtitles never seem to contradict each other.
 */
function describeHistorical(historical, incidentMemory) {

  const count = historical?.candidates?.length;

  if (count == null) return 'Unavailable';

  const linkedPast = incidentMemory?.status === 'ready'
    ? (incidentMemory.result?.summary?.historicalRecords ?? incidentMemory.result?.summary?.priorFailures ?? 0)
    : 0;

  if (count === 0) {
    return linkedPast > 0
      ? 'No other similar issues found by search · linked past failures are under Incident Memory'
      : 'No similar past issues found by search';
  }

  return formatCount(count, 'similar past issue found by search', 'similar past issues found by search');

}


function describeIncidentMemory(incidentMemory) {

  if (incidentMemory?.status === 'ready') {

    const summary = incidentMemory.result?.summary || {};

    const risk = summary.overallRisk || summary.historicalRisk || 'unknown';

    const parts = [`Risk: ${RISK_WORDS[risk] || risk}`];

    const past = summary.historicalRecords ?? summary.priorFailures;

    if (past !== undefined) {
      parts.push(formatCount(past, 'past failure', 'past failures'));
    }

    if (summary.downstreamRisks) {
      parts.push(formatCount(summary.downstreamRisks, 'downstream issue', 'downstream issues'));
    }

    if (summary.openRelatedIssues) {
      parts.push(formatCount(summary.openRelatedIssues, 'open related issue', 'open related issues'));
    }

    return parts.join(' · ');

  }

  if (incidentMemory?.status === 'loading' || incidentMemory?.status === 'idle') {
    return 'Analysing incident history…';
  }

  return 'Unavailable';

}


/**
 * Documentation subtitle: says when Confluence could not be searched
 * instead of reporting "0 documents".
 */
function describeDocumentation(documentation, source) {

  if (documentation?.access?.code === 'CONFLUENCE_ACCESS_DENIED') {
    return 'Confluence not connected';
  }

  if (!documentation && source?.status === 'failed') {
    return 'Confluence unavailable';
  }

  return formatCount(
    documentation?.documents?.length,
    'document',
    'documents'
  );

}


export function createCategories(snapshot, incidentMemory, remediation, releaseConfidence, mitigation, verification, knowledge) {

  const context = snapshot?.context || {};

  const jira = context.jira;

  const traversal = context.dependencyTraversal;

  const teamwork = context.teamworkGraph;

  const operational = context.jiraServiceManagement;

  const development = context.developmentContext;

  const documentation = context.confluence;

  const historical = context.historicalKnowledge;

  const codeContext = context.codeContext;

  const codeSource = snapshot?.sources?.bitbucket;


  return [

    {
      id: 'engineering',

      title: 'Engineering Context',

      subtitle: formatCount(
        traversal?.issues?.length,
        'connected issue',
        'connected issues'
      ),

      component: EngineeringEvidence,

      searchTerms:
        'jira dependency blockers ownership teams discussions',

      searchData: [
        jira,
        traversal,
        teamwork,
        context.issueGraph
      ]
    },

    {
      id: 'operational',

      title: 'Operational Context',

      subtitle: operational
        ? `${
            formatCount(
              operational.statistics?.incidents,
              'incident',
              'incidents'
            )
          } · ${
            formatCount(
              operational.statistics?.totalSlaMetrics,
              'SLA metric',
              'SLA metrics'
            )
          }`
        : 'Unavailable',

      component: OperationalEvidence,

      searchTerms:
        'incident sla resolution lifecycle outage mitigation',

      searchData:
        operational?.incidents || []
    },

    {
      id: 'infrastructure',

      title: 'Infrastructure',

      subtitle: operational
        ? `${
            formatCount(
              operational.services?.length,
              'service',
              'services'
            )
          } · ${
            formatCount(
              operational.serviceDependencies
                ?.statistics?.dependencies,
              'dependency',
              'dependencies'
            )
          }`
        : 'Unavailable',

      component: InfrastructureEvidence,

      searchTerms:
        'assets services criticality database registry tier',

      searchData: [
        operational?.services,
        operational?.serviceDependencies
      ]
    },

    {
      id: 'development',

      title: 'Development Context',

      subtitle: formatCount(
        development?.pullRequests?.length,
        'pull request',
        'pull requests'
      ),

      component: DevelopmentEvidence,

      searchTerms:
        'bitbucket pull requests pr repository approvals reviewers',

      searchData: development
    },

    {
      id: 'code-intelligence',

      icon: 'code',

      title: 'Code Intelligence',

      subtitle: codeContext
        ? `${formatCount(codeContext.changedFiles?.length, 'changed file', 'changed files')} A� ${formatCount(codeContext.findings?.length, 'code risk', 'code risks')}`
        : codeSource?.status && codeSource.status !== 'not_integrated'
          ? 'Unavailable'
          : 'Bitbucket not connected',

      component: CodeIntelligenceEvidence,

      searchTerms:
        'bitbucket code intelligence repository pull request changed files symbols imports dependencies code risk ast diff',

      searchData: codeContext || codeSource || null
    },

    {
      id: 'documentation',

      title: 'Documentation',

      subtitle: describeDocumentation(
        documentation,
        snapshot?.sources?.confluence
      ),

      component: DocumentationEvidence,

      searchTerms:
        'confluence documentation runbook architecture decisions',

      searchData: documentation
    },

    {
      id: 'historical',

      title: 'Historical Knowledge',

      subtitle: describeHistorical(historical, incidentMemory),

      component: HistoricalEvidence,

      searchTerms:
        'historical incidents failures previous fixes recurrence',

      searchData:
        historical?.candidates || []
    },

    {
      id: 'incident-memory',

      icon: 'historical',

      title: 'Incident Memory Analysis',

      subtitle: describeIncidentMemory(incidentMemory),

      component: IncidentMemoryEvidence,

      searchTerms:
        'incident memory m2 recurrence root cause patterns postmortem lessons similar',

      searchData: incidentMemory?.result
        ? [
            incidentMemory.result.findings,
            incidentMemory.result.data?.historicalMatches
          ]
        : []
    },

    {
      id: 'remediation',

      icon: 'remediation',

      title: 'Mitigation Plan',

      subtitle: describeRemediation(remediation),

      component: RemediationEvidence,

      searchTerms:
        'remediation mitigation plan m4 strategy fix safeguard rollout rollback owner actions',

      searchData: remediation?.result
        ? [
            remediation.result.data?.actions,
            remediation.result.data?.strategies,
            remediation.result.data?.historicalFixes
          ]
        : []
    },

    {
      id: 'mitigation',

      icon: 'mitigation',

      title: 'Mitigation Tracking',

      subtitle: describeMitigation(mitigation, remediation),

      component: MitigationEvidence,

      searchTerms:
        'mitigation management s1 approved plan tracker jira subtask owner due date done dropped accepted history',

      searchData: mitigation?.result
        ? [
            mitigation.result.data?.items,
            mitigation.result.data?.history
          ]
        : []
    },

    {
      id: 'verification',

      icon: 'verification',

      title: 'Verification',

      subtitle: describeVerification(verification, mitigation),

      component: VerificationEvidence,

      searchTerms:
        'verification engine s2 verified failed proof test evidence attachment confluence link reassess unresolved risks',

      searchData: verification?.result
        ? [
            verification.result.data?.items,
            verification.result.data?.history
          ]
        : []
    },

    {
      id: 'knowledge',

      icon: 'knowledge',

      title: 'Knowledge Retention',

      subtitle: describeKnowledge(knowledge, mitigation),

      component: KnowledgeRetentionEvidence,

      searchTerms:
        'knowledge retention s3 verified outcomes lessons retained reuse mitigation verification sign-off provenance',

      searchData: knowledge?.result
        ? [
            knowledge.result.data?.items,
            knowledge.result.data?.needsReview,
            knowledge.result.data?.outcomes
          ]
        : []
    },

    {
      id: 'release',

      icon: 'release',

      title: 'Release Confidence',

      subtitle: describeReleaseConfidence(releaseConfidence),

      component: ReleaseConfidenceEvidence,

      searchTerms:
        'release confidence readiness m5 verdict blocked ready score conditions approval verification',

      searchData: releaseConfidence?.result
        ? [
            releaseConfidence.result.data?.conditions,
            releaseConfidence.result.data?.nextSteps
          ]
        : []
    },

    {
      id: 'diagnostics',

      title: 'Technical Diagnostics',

      subtitle: 'Advanced information',

      component: TechnicalDiagnostics,

      searchTerms:
        'validation storage snapshot keywords warnings coverage sources',

      searchData: [
        snapshot?.validation,
        snapshot?.persistence,
        snapshot?.sources,
        snapshot?.warnings,
        historical?.extraction
      ]
    }

  ];

}


export default function EvidenceTab({
  snapshot,
  incidentMemory,
  remediation,
  releaseConfidence,
  mitigation,
  verification,
  knowledge,
  focusRequest,
  onAnalysisChanged = null
}) {

  const [search, setSearch] =
    useState('');

  const [expanded, setExpanded] =
    useState([]);

  // "evidence" (engineering evidence) or "governance" (M3 validation and
  // governance obligations).
  const [view, setView] =
    useState('evidence');

  // Governance is evaluated against the persisted context snapshot.
  const snapshotId =
    snapshot?.persistence?.status === 'persisted'
      ? snapshot.persistence.snapshotId
      : null;


  const categories = useMemo(
    () => createCategories(snapshot, incidentMemory, remediation, releaseConfidence, mitigation, verification, knowledge),
    [snapshot, incidentMemory, remediation, releaseConfidence, mitigation, verification, knowledge]
  );


  const searchIndex = useMemo(() => {

    return categories.map(category => ({

      ...category,

      searchableText: [

        category.title,

        category.subtitle,

        category.searchTerms,

        JSON.stringify(category.searchData ?? '')

      ]
        .join(' ')
        .toLowerCase()

    }));

  }, [categories]);


  const visibleCategories = useMemo(() => {

    const query =
      search.trim().toLowerCase();

    if (!query) {
      return searchIndex;
    }

    const terms =
      query.split(/\s+/);

    return searchIndex.filter(category =>

      terms.every(term =>
        category.searchableText.includes(term)
      )

    );

  }, [search, searchIndex]);


  // Open a category when requested by Overview.

  useEffect(() => {

    if (!focusRequest?.categoryId) {
      return;
    }

    const categoryId =
      focusRequest.categoryId;

    setView('evidence');

    if (!categories.some(
      category => category.id === categoryId
    )) {
      return;
    }

    setSearch('');

    setExpanded(current =>

      current.includes(categoryId)
        ? current
        : [...current, categoryId]

    );

    const frame = requestAnimationFrame(() => {

      const target = document.getElementById(
        `cl-evidence-button-${categoryId}`
      );

      target?.scrollIntoView({
        block: 'nearest'
      });

      target?.focus({
        preventScroll: true
      });

    });

    return () => cancelAnimationFrame(frame);

  }, [focusRequest, categories]);


  function toggleSection(id) {

    setExpanded(current =>

      current.includes(id)

        ? current.filter(
            item => item !== id
          )

        : [...current, id]

    );

  }


  function expandAll() {

    setExpanded(current => [

      ...new Set([

        ...current,

        ...visibleCategories.map(
          category => category.id
        )

      ])

    ]);

  }


  function collapseAll() {

    setExpanded([]);

  }


  return (

    <div className="cl-evidence-tab">

      <div
        className="cl-evidence-views"
        role="group"
        aria-label="Evidence view"
      >

        <button
          type="button"
          className="cl-evidence-view-button"
          aria-pressed={view === 'evidence'}
          onClick={() => setView('evidence')}
        >
          Engineering evidence
        </button>

        <button
          type="button"
          className="cl-evidence-view-button"
          aria-pressed={view === 'governance'}
          onClick={() => setView('governance')}
        >
          Validation &amp; governance
        </button>

      </div>


      {view === 'governance' && (

        <>

          <div className="cl-evidence-heading">

            <h3>Validation &amp; Governance</h3>

            <p>
              What must be validated, reviewed or resolved before
              this change proceeds, and the evidence for it.
            </p>

          </div>

          <GovernanceView
            snapshotId={snapshotId}
            onChanged={onAnalysisChanged}
          />

        </>

      )}


      {view === 'evidence' && (<>

      <div className="cl-evidence-heading">

        <h3>Engineering Evidence</h3>

        <p>
          Explore the information supporting
          the current engineering change.
        </p>

      </div>


      <input

        type="search"

        className="cl-evidence-search"

        placeholder="Search issues, incidents, services..."

        aria-label="Search engineering evidence"

        value={search}

        onChange={event =>
          setSearch(event.target.value)
        }

      />


      <div className="cl-evidence-toolbar">

        <span className="cl-evidence-count">

          {visibleCategories.length} of {' '}
          {categories.length} sections shown

        </span>


        <div className="cl-evidence-toolbar-actions">

          <button

            type="button"

            className="cl-evidence-toolbar-button"

            onClick={expandAll}

            disabled={
              visibleCategories.length === 0
            }

          >
            Expand all
          </button>


          <button

            type="button"

            className="cl-evidence-toolbar-button"

            onClick={collapseAll}

            disabled={expanded.length === 0}

          >
            Collapse all
          </button>

        </div>

      </div>


      {visibleCategories.length === 0 && (

        <EvidenceEmpty

          title="No matching evidence"

          description={
            'Try an issue key, service name or another search term.'
          }

        />

      )}


      {visibleCategories.map(category => {

        const Component =
          category.component;

        const isExpanded =
          expanded.includes(category.id);


        return (

          <EvidenceSection

            key={category.id}

            id={category.id}

            title={category.title}

            subtitle={category.subtitle}

            icon={
              <EvidenceIcon
                type={category.icon || category.id}
              />
            }

            expanded={isExpanded}

            onToggle={() =>
              toggleSection(category.id)
            }

          >

            {isExpanded && (

              <Component
                snapshot={snapshot}
                incidentMemory={incidentMemory}
                remediation={remediation}
                releaseConfidence={releaseConfidence}
                mitigation={mitigation}
                verification={verification}
                knowledge={knowledge}
              />

            )}

          </EvidenceSection>

        );

      })}

      </>)}

    </div>

  );

}