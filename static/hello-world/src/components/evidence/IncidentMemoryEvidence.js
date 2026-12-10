import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


const RELATIONSHIP_LABELS = {
  EXPLICIT_LINK: 'Explicitly linked in Jira',
  TRAVERSED: 'Connected through dependencies',
  INFERRED: 'Inferred similarity (not linked)'
};


const RECORD_TYPE_LABELS = {
  INCIDENT: 'Previous incident',
  PRIOR_FAILURE: 'Prior failure',
  HISTORICAL_ISSUE: 'Similar historical issue'
};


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


  return (
    <>

      <EvidenceCard
        title="Historical analysis summary"
        subtitle={`Module M2 · ${result.status}`}
      >

        <EvidenceField label="Historical risk" value={summary.historicalRisk} />

        <EvidenceField label="Assessment" value={summary.headline} />

        <EvidenceField label="Recurrence alerts" value={summary.recurrenceAlerts} />

        <EvidenceField label="Previous incidents" value={summary.previousIncidents} />

        <EvidenceField label="Prior failures" value={summary.priorFailures} />

        <EvidenceField label="Similar historical issues" value={summary.similarHistoricalIssues} />

        <EvidenceField label="Relevant postmortems" value={summary.relevantPostmortems} />

        <p className="cl-evidence-text">

          Relevance scores rank historical records. They are not
          probabilities and a contextual match does not prove causality.

        </p>

      </EvidenceCard>


      {(result.limitations || []).length > 0 && (

        <EvidenceCard title="Analysis limitations" tone="neutral">

          <ul className="cl-evidence-list">

            {result.limitations.map(limitation => (
              <li key={limitation}>{limitation}</li>
            ))}

          </ul>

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

          <EvidenceField label="Relevance" value={postmortem.relevance} />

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
          title="No relevant historical records"
          description={
            result.status === 'completed'
              ? 'No relevant records were found in the collected context.'
              : 'Some sources were unavailable, so history may be incomplete.'
          }
        />

      )}


      {matches.map(match => (

        <EvidenceCard
          key={`match-${match.key}`}
          title={`${match.key} — ${match.summary}`}
          subtitle={`${RECORD_TYPE_LABELS[match.recordType] || match.recordType} · ${match.relevanceTier} match (${match.relevanceScore})`}
          tone="historical"
        >

          <EvidenceField
            label="Relationship"
            value={RELATIONSHIP_LABELS[match.relationship] || match.relationship}
          />

          <EvidenceField label="Status" value={match.status} />

          <EvidenceField label="Resolution" value={match.resolution} />

          <EvidenceField label="Fix effectiveness" value={match.fixEffectiveness} />

          <EvidenceField label="Root cause" value={match.rootCauseStatement} />

          <EvidenceField label="Why it matches" value={match.reasons} />

          {match.cautions.length > 0 && (
            <EvidenceField label="Cautions" value={match.cautions} />
          )}

          <EvidenceDetails
            title="Similarity breakdown"
            data={match.dimensions}
          />

        </EvidenceCard>

      ))}

    </>
  );

}
