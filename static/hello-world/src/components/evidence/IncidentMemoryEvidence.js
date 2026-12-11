import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';
import { humanizeKey } from '../../utils/evidenceFormat';


const RELATIONSHIP_LABELS = {
  EXPLICIT_LINK: 'Explicitly linked in Jira',
  TRAVERSED: 'Connected through dependencies',
  INFERRED: 'Inferred similarity (not linked)'
};


const COVERAGE_LABELS = {
  implemented: 'covered by completed work',
  planned: 'planned in connected work',
  'no-evidence-found': 'no covering work found'
};


const STRATEGY_LABELS = {
  reuse: 'reuse a previous fix',
  adapt: 'adapt and combine previous fixes',
  generate: 'no applicable previous fix'
};


const RECORD_TYPE_LABELS = {
  INCIDENT: 'Previous incident',
  PRIOR_FAILURE: 'Prior failure',
  HISTORICAL_ISSUE: 'Similar historical issue'
};


// Records that are not history get a label that says what they are.
const RECORD_CLASS_LABELS = {
  DOWNSTREAM: 'Downstream work (depends on this change)',
  OPEN_RELATED: 'Open related issue (raised after this change)'
};


const RISK_LABELS = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Informational',
  'none-detected': 'None found',
  unknown: 'Unknown (sources missing)'
};


const EFFECTIVENESS_LABELS = {
  unresolved: 'Not fixed yet',
  effective: 'Fixed',
  ineffective: 'Closed without an effective fix',
  duplicate: 'Closed as duplicate',
  unknown: 'Not recorded'
};


const POSTMORTEM_RELEVANCE = {
  'mentions-historical-record': 'Documents a related past record',
  'mentions-change': 'Mentions this change',
  'shared-failure-mechanism': 'Shares a failure mechanism'
};


function matchLabel(match) {

  return RECORD_CLASS_LABELS[match.recordClass] ||
    RECORD_TYPE_LABELS[match.recordType] ||
    match.recordType;

}


function ageText(days) {

  if (days === null || days === undefined) return null;

  if (days === 0) return 'today';

  if (days === 1) return 'yesterday';

  return `${days} days ago`;

}


/**
 * Evidence view for M2 — Incident Memory.
 *
 * Shows the backend analysis exactly as produced: findings, ranked
 * historical matches with their similarity breakdown, recurring
 * root-cause patterns, relevant postmortems and analysis limitations.
 */
export default function IncidentMemoryEvidence({ incidentMemory }) {

  const status = incidentMemory?.status;

  if (status === 'loading' || status === 'idle') {

    return (
      <EvidenceEmpty
        title="Incident Memory analysis in progress"
        description="Historical analysis runs after the context snapshot is saved."
      />
    );

  }

  const result = incidentMemory?.result;

  if (!result) {

    return (
      <EvidenceEmpty
        title="Incident Memory analysis unavailable"
        description={incidentMemory?.error}
      />
    );

  }

  const summary = result.summary || {};

  const data = result.data || {};

  const matches = data.historicalMatches || [];

  const patterns = data.rootCausePatterns || [];

  const postmortems = data.postmortems || [];

  const checks = data.preventionChecks || [];

  const documentedActions = data.documentedPreventionActions || [];

  const recurrences = data.recurrencesAfterFix || [];

  const strategy = data.resolutionStrategy;

  const knowledge = data.resolutionKnowledge;


  return (
    <>

      <EvidenceCard
        title="Incident history summary"
        subtitle={result.status === 'completed' ? 'All sources checked' : 'Some sources could not be checked'}
      >

        <p className="cl-evidence-text">{summary.headline}</p>

        <EvidenceField label="Overall risk" value={RISK_LABELS[summary.overallRisk] || summary.overallRisk} />

        <EvidenceField label="Risk from past failures" value={RISK_LABELS[summary.historicalRisk] || summary.historicalRisk} />

        {summary.relatedRisk !== undefined && (
          <EvidenceField label="Risk from open related work" value={RISK_LABELS[summary.relatedRisk] || summary.relatedRisk} />
        )}

        <EvidenceField label="Previous incidents" value={summary.previousIncidents ?? 0} />

        <EvidenceField label="Prior failures" value={summary.priorFailures ?? 0} />

        <EvidenceField label="Similar past issues" value={summary.similarHistoricalIssues ?? 0} />

        <EvidenceField label="Downstream work" value={summary.downstreamRisks ?? 0} />

        <EvidenceField label="Open related issues" value={summary.openRelatedIssues ?? 0} />

        <EvidenceField label="Recurring patterns" value={summary.recurrenceAlerts ?? 0} />

        <EvidenceField label="Relevant postmortems" value={summary.relevantPostmortems ?? 0} />

        <p className="cl-evidence-text cl-evidence-muted">

          Relevance scores rank records. They are not probabilities, and a
          match does not prove causality.

        </p>

      </EvidenceCard>


      {(result.limitations || []).length > 0 && (

        <EvidenceCard title="What could not be checked" tone="neutral">

          <ul className="cl-evidence-list">

            {result.limitations.map(limitation => (
              <li key={limitation}>{limitation}</li>
            ))}

          </ul>

        </EvidenceCard>

      )}


      {checks.length > 0 && (

        <EvidenceCard
          title="Proposed prevention checks"
          subtitle="From failure mechanisms this change shares with history"
          tone="warning"
        >

          {checks.map(check => (

            <EvidenceDetails
              key={check.id}
              title={`${check.title} · ${check.priority} priority · ${COVERAGE_LABELS[check.coverage.status] || check.coverage.status}`}
            >

              <p className="cl-evidence-text">{check.check}</p>

              <EvidenceField label="Passing evidence" value={check.expectedEvidence} />

              <EvidenceField label="Based on" value={check.sourceRecordKeys} />

              <EvidenceField
                label="Connected work"
                value={check.coverage.workItems.map(item => `${item.key} (${item.status || 'unknown'})`)}
              />

            </EvidenceDetails>

          ))}

        </EvidenceCard>

      )}


      {documentedActions.length > 0 && (

        <EvidenceCard
          title="Documented lessons and action items"
          subtitle="Quoted from postmortems and historical records"
          tone="historical"
        >

          <ul className="cl-evidence-list">

            {documentedActions.map(action => (
              <li key={action.id}>
                {action.text} ({action.sourceId})
              </li>
            ))}

          </ul>

        </EvidenceCard>

      )}


      {recurrences.map(recurrence => (

        <EvidenceCard
          key={`recurrence-${recurrence.laterKey}-${recurrence.earlierKey}`}
          title={`${recurrence.laterKey} recurred after the fix for ${recurrence.earlierKey}`}
          subtitle="Inferred from dates, shared mechanisms and shared components or services"
          tone="warning"
        >

          <EvidenceField label="Shared mechanisms" value={recurrence.sharedMechanisms} />

          <EvidenceField label="Earlier fix resolved" value={recurrence.earlierResolvedAt} />

          <EvidenceField label="Problem raised again" value={recurrence.laterCreatedAt} />

        </EvidenceCard>

      ))}


      {strategy && (

        <EvidenceCard
          title={`Previous fixes: ${STRATEGY_LABELS[strategy.mode] || strategy.mode}`}
          subtitle="Reference material for remediation planning"
          tone="neutral"
        >

          <p className="cl-evidence-text">{strategy.rationale}</p>

          {strategy.references.map(reference => (

            <EvidenceField
              key={reference.key}
              label={reference.key}
              value={
                reference.fixStatement ||
                reference.pullRequests.map(pr => pr.title).filter(Boolean).join(', ') ||
                reference.resolution
              }
            />

          ))}

          {strategy.uncoveredMechanisms?.length > 0 && (
            <EvidenceField label="Not covered by history" value={strategy.uncoveredMechanisms.map(humanizeKey)} />
          )}

          {strategy.cautions?.length > 0 && (
            <EvidenceField label="Cautions" value={strategy.cautions} />
          )}

        </EvidenceCard>

      )}


      {patterns.map(pattern => (

        <EvidenceCard
          key={`pattern-${pattern.id}`}
          title={`Root-cause pattern: ${pattern.label}`}
          subtitle={
            pattern.presentInChange
              ? 'Recurrence alert · also present in this change'
              : 'Historical pattern'
          }
          tone="historical"
        >

          <EvidenceField label="Occurrences" value={pattern.occurrences} />

          <EvidenceField label="Records" value={pattern.recordKeys} />

          <EvidenceField label="Unresolved records" value={pattern.unresolvedRecords} />

          <EvidenceField label="Effective fixes" value={pattern.effectiveFixes} />

          <EvidenceField label="Ineffective fixes" value={pattern.ineffectiveFixes} />

          {pattern.rootCauseStatements.length > 0 && (

            <EvidenceDetails title="Recorded root-cause statements">

              <ul className="cl-evidence-list">

                {pattern.rootCauseStatements.map(item => (
                  <li key={item.key}>
                    {item.key}: {item.statement}
                  </li>
                ))}

              </ul>

            </EvidenceDetails>

          )}

        </EvidenceCard>

      ))}


      {postmortems.map(postmortem => (

        <EvidenceCard
          key={`postmortem-${postmortem.id}`}
          title={postmortem.title}
          subtitle="Relevant postmortem"
          tone="historical"
        >

          <EvidenceField label="Relevance" value={POSTMORTEM_RELEVANCE[postmortem.relevance] || postmortem.relevance} />

          <EvidenceField label="Documents" value={postmortem.mentionedRecordKeys} />

          <EvidenceField label="Root cause" value={postmortem.rootCauseStatement} />

          {postmortem.lessons.length > 0 && (

            <EvidenceDetails title="Documented lessons">

              <ul className="cl-evidence-list">

                {postmortem.lessons.map(lesson => (
                  <li key={lesson}>{lesson}</li>
                ))}

              </ul>

            </EvidenceDetails>

          )}

        </EvidenceCard>

      ))}


      {matches.length === 0 && (

        <EvidenceEmpty
          title="No past failures found"
          description={
            result.status === 'completed'
              ? 'No relevant records were found for this change.'
              : 'Some sources could not be checked, so history may be incomplete. See "What could not be checked" above.'
          }
        />

      )}


      {matches.map(match => (

        <EvidenceCard
          key={`match-${match.key}`}
          title={`${match.key} — ${match.summary}`}
          subtitle={
            match.recordClass && match.recordClass !== 'HISTORICAL'
              ? matchLabel(match)
              : `${matchLabel(match)} · ${match.relevanceTier} match (score ${match.relevanceScore})`
          }
          tone={match.recordClass && match.recordClass !== 'HISTORICAL' ? 'warning' : 'historical'}
        >

          <EvidenceField
            label="Relationship"
            value={
              match.linkRelationship
                ? `${match.linkRelationship} (linked in Jira)`
                : RELATIONSHIP_LABELS[match.relationship] || match.relationship
            }
          />

          <EvidenceField label="Status" value={match.status} />

          {match.priority && (
            <EvidenceField label="Priority" value={match.priority} />
          )}

          {match.createdAt && (
            <EvidenceField
              label="Created"
              value={`${ageText(match.ageDays) || ''}${match.timing === 'after-change' ? ' (after this change)' : match.timing === 'before-change' ? ' (before this change)' : ''}`.trim()}
            />
          )}

          <EvidenceField label="Resolution" value={match.resolution} fallback="Not resolved" />

          <EvidenceField label="Fix status" value={EFFECTIVENESS_LABELS[match.fixEffectiveness] || match.fixEffectiveness} />

          {(match.recordClass || 'HISTORICAL') === 'HISTORICAL' ? (
            <>
              <EvidenceField label="Root cause" value={match.rootCauseStatement} fallback="Not recorded" />

              <EvidenceField label="Recorded fix" value={match.fixStatement} fallback="Not recorded" />
            </>
          ) : (
            <>
              {match.rootCauseStatement && (
                <EvidenceField label="Root cause" value={match.rootCauseStatement} />
              )}

              {match.fixStatement && (
                <EvidenceField label="Recorded fix" value={match.fixStatement} />
              )}
            </>
          )}

          {match.lessons?.length > 0 && (
            <EvidenceField label="Lessons" value={match.lessons} />
          )}

          <EvidenceField
            label={(match.recordClass || 'HISTORICAL') === 'HISTORICAL' ? 'Why it matches' : 'Why it is relevant'}
            value={match.reasons}
          />

          {match.cautions.length > 0 && (
            <EvidenceField label="Cautions" value={match.cautions} />
          )}

          <EvidenceDetails
            title="Similarity breakdown"
            data={match.dimensions}
          />

        </EvidenceCard>

      ))}


      {knowledge?.relationships?.length > 0 && (

        <EvidenceCard
          title="Resolution knowledge graph"
          subtitle="Problem-solving relationships derived by Incident Memory"
          tone="neutral"
        >

          <EvidenceDetails title={`${knowledge.relationships.length} relationships`}>

            <ul className="cl-evidence-list">

              {knowledge.relationships.map(relationship => (
                <li key={relationship.id}>
                  {relationship.source} {relationship.type} {relationship.target} ({relationship.basis})
                </li>
              ))}

            </ul>

          </EvidenceDetails>

        </EvidenceCard>

      )}

    </>
  );

}
