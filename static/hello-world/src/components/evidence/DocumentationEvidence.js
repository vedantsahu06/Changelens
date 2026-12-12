import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import {
  pageExcerpt
} from '../../utils/evidenceFormat';


export default function DocumentationEvidence({ snapshot }) {

  const confluence =
    snapshot?.context?.confluence;

  if (!confluence) {

    return (
      <EvidenceEmpty
        title="Documentation context unavailable"
        status={snapshot?.sources?.confluence?.status}
      />
    );

  }

  const documents = confluence.documents || [];

  return (
    <>

      <EvidenceCard title="Documentation summary">

        <EvidenceField
          label="Collection"
          value={confluence.status}
        />

        <EvidenceField
          label="Documents discovered"
          value={documents.length}
        />

      </EvidenceCard>


      {documents.length === 0 && (

        <EvidenceEmpty
          title="No relevant documents discovered"
          status={confluence.status}
        />

      )}


      {documents.map(document => (

        <EvidenceCard
          key={document.id}

          title={document.title}

          subtitle="Confluence document"
        >

          <EvidenceField
            label="Version"
            value={document.version}
          />

          <EvidenceField
            label="Updated"
            value={document.updatedAt}
          />

          <EvidenceField
            label="Document status"
            value={document.status}
          />

          <EvidenceField
            label="Matched terms"
            value={document.matchedTerms}
          />

          <EvidenceField
            label="Relationship"
            value={
              document.explicitIssueMention
                ? 'Explicit issue mention'
                : 'Potentially related document'
            }
          />

          <EvidenceDetails
            title="Page excerpt"
            text={pageExcerpt(document.content) || ''}
          />

          <EvidenceDetails
            title="Document retrieval evidence"
            data={document.evidence}
          />

        </EvidenceCard>

      ))}

      <EvidenceDetails
        title="Collection warnings"
        data={confluence.warnings || []}
      />

    </>
  );

}