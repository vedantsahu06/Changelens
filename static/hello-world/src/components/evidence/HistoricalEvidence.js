import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


export default function HistoricalEvidence({ snapshot }) {

  const historical =
    snapshot?.context?.historicalKnowledge;

  if (!historical) {

    return (
      <EvidenceEmpty
        title="Historical knowledge unavailable"
        status={
          snapshot?.sources?.historicalKnowledge?.status
        }
      />
    );

  }

  const candidates = historical.candidates || [];

  const statistics = historical.statistics || {};

  return (
    <>

      <EvidenceCard
        title="Historical discovery summary"
        subtitle="Independent historical retrieval"
      >

        <EvidenceField
          label="Collection"
          value={historical.status}
        />

        <EvidenceField
          label="Records retrieved"
          value={statistics.retrieved}
        />

        <EvidenceField
          label="Existing records excluded"
          value={statistics.duplicatesExcluded}
        />

        <EvidenceField
          label="Unrelated records excluded"
          value={statistics.unrelatedExcluded}
        />

        <EvidenceField
          label="New historical candidates"
          value={candidates.length}
        />

        <p className="cl-evidence-text">

          These records are potentially relevant
          historical matches. They do not represent
          confirmed dependencies or verified
          mitigation recommendations.

        </p>

      </EvidenceCard>


      {candidates.length === 0 && (

        <EvidenceEmpty
          title="No additional historical matches"
          status={historical.status}
        />

      )}


      {candidates.map(candidate => (

        <EvidenceCard
          key={candidate.key}

          title={`${candidate.key} — ${candidate.summary}`}

          subtitle="Potential historical relevance"

          tone="historical"
        >

          <EvidenceField
            label="Status"
            value={candidate.status}
          />

          <EvidenceField
            label="Priority"
            value={candidate.priority}
          />

          <EvidenceField
            label="Resolution"
            value={candidate.resolution}
          />

          <EvidenceField
            label="Explicit Jira link"
            value={
              candidate.retrievalEvidence?.explicitlyLinked
            }
          />

          <EvidenceField
            label="Matching keywords"
            value={
              candidate.retrievalEvidence?.matchedKeywords
            }
          />

          <EvidenceField
            label="Matching labels"
            value={
              candidate.retrievalEvidence?.matchedLabels
            }
          />

          <EvidenceField
            label="Matching terms"
            value={
              candidate.retrievalEvidence?.matchedTermCount
            }
          />

          <EvidenceDetails
            title="Historical problem and mitigation evidence"
            text={candidate.description || ''}
          />

          <EvidenceDetails
            title="Retrieval evidence"
            data={candidate.retrievalEvidence}
          />

        </EvidenceCard>

      ))}

    </>
  );

}