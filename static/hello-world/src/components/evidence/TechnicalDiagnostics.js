import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';


function formatSize(bytes) {

  if (bytes == null) {
    return null;
  }

  return `${(bytes / 1024).toFixed(2)} KiB`;

}


export default function TechnicalDiagnostics({ snapshot }) {

  const validation = snapshot?.validation;

  const persistence = snapshot?.persistence;

  const historical =
    snapshot?.context?.historicalKnowledge;

  return (
    <>

      {/* Context validation */}

      {validation && (

        <EvidenceCard title="Context validation">

          <EvidenceField
            label="Validation status"
            value={validation.status}
          />

          <EvidenceField
            label="Graph integrity"
            value={validation.graphIntegrity}
          />

          <EvidenceField
            label="Unique entities"
            value={validation.statistics?.uniqueEntities}
          />

          <EvidenceField
            label="Unique relationships"
            value={validation.statistics?.uniqueRelationships}
          />

          <EvidenceField
            label="Integrity errors"
            value={validation.statistics?.errors}
          />

          <EvidenceField
            label="Coverage warnings"
            value={validation.statistics?.warnings}
          />

          <EvidenceDetails
            title="Validation errors"
            data={validation.errors || []}
          />

          <EvidenceDetails
            title="Validation warnings"
            data={validation.warnings || []}
          />

        </EvidenceCard>

      )}


      {/* Snapshot persistence */}

      {persistence && (

        <EvidenceCard title="Snapshot persistence">

          <EvidenceField
            label="Status"
            value={persistence.status}
          />

          <EvidenceField
            label="Snapshot ID"
            value={persistence.snapshotId}
          />

          <EvidenceField
            label="Schema version"
            value={persistence.schemaVersion}
          />

          <EvidenceField
            label="Created"
            value={persistence.createdAt}
          />

          <EvidenceField
            label="Expires"
            value={persistence.expiresAt}
          />

          <EvidenceField
            label="Original size"
            value={formatSize(persistence.sizeBytes)}
          />

          <EvidenceField
            label="Compressed size"
            value={formatSize(persistence.compressedBytes)}
          />

          <EvidenceField
            label="Stored size"
            value={formatSize(persistence.storedBytes)}
          />

          <EvidenceField
            label="Compression reduction"
            value={
              persistence.sizeBytes > 0 &&
              persistence.compressedBytes != null

                ? `${
                    (
                      100 -
                      persistence.compressedBytes /
                      persistence.sizeBytes * 100
                    ).toFixed(2)
                  }%`

                : null
            }
          />

          {persistence.error && (

            <EvidenceField
              label="Storage error"
              value={persistence.error}
            />

          )}

        </EvidenceCard>

      )}


      {/* Source availability */}

      <EvidenceCard title="Source availability">

        {Object.entries(snapshot?.sources || {})
          .map(([source, information]) => (

            <EvidenceField
              key={source}
              label={source}
              value={
                information?.status?.replaceAll('_', ' ')
              }
            />

          ))}

        <EvidenceDetails
          title="Source collection metadata"
          data={snapshot?.sources || {}}
        />

      </EvidenceCard>


      {/* Historical retrieval diagnostics */}

      {historical && (

        <EvidenceCard title="Historical retrieval diagnostics">

          <EvidenceField
            label="Pages retrieved"
            value={historical.statistics?.pages}
          />

          <EvidenceField
            label="Extracted keywords"
            value={
              historical.extraction?.keywords?.length
            }
          />

          <EvidenceDetails
            title="Keyword extraction and weights"
            data={historical.extraction}
          />

          <EvidenceDetails
            title="Historical search query"
            text={historical.query || ''}
          />

          <EvidenceDetails
            title="Search scope"
            data={historical.searchScope}
          />

        </EvidenceCard>

      )}


      {/* Collection warnings */}

      <EvidenceCard title="Collection warnings">

        <EvidenceField
          label="Total warnings"
          value={snapshot?.warnings?.length}
        />

        {(snapshot?.warnings || []).map((warning, index) => (

          <EvidenceDetails
            key={index}
            title={`${warning.source || 'Context'} warning`}
            data={warning}
          />

        ))}

      </EvidenceCard>


      <EvidenceDetails
        title="Raw context snapshot (for developers)"
        raw={snapshot}
      />

    </>
  );

}