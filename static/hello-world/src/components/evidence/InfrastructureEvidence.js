import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


export default function InfrastructureEvidence({ snapshot }) {

  const operational =
    snapshot?.context?.jiraServiceManagement;

  if (!operational) {

    return (
      <EvidenceEmpty
        title="Infrastructure context unavailable"
        status={
          snapshot?.sources?.jiraServiceManagement?.status
        }
      />
    );

  }

  const services = operational.services || [];

  const dependencies = operational.serviceDependencies;

  const statistics = operational.statistics || {};


  return (
    <>

      <EvidenceCard title="Infrastructure summary">

        <EvidenceField
          label="Unique services"
          value={statistics.services}
        />

        <EvidenceField
          label="Hydrated services"
          value={statistics.hydratedServices}
        />

        <EvidenceField
          label="Unhydrated services"
          value={statistics.unhydratedServices}
        />

        <EvidenceField
          label="Tier 1 services"
          value={statistics.criticalServices}
        />

        <EvidenceField
          label="Incidents with service references"
          value={statistics.incidentsWithAffectedServices}
        />

        <EvidenceField
          label="Infrastructure dependencies"
          value={dependencies?.statistics?.dependencies}
        />

      </EvidenceCard>


      {services.length === 0 && (

        <EvidenceEmpty
          title="No associated services discovered"
          status={operational.status}
        />

      )}


      {services.map(service => (

        <EvidenceCard
          key={service.id}

          title={service.name || 'Unidentified service'}

          subtitle="Associated software service"

          tone={
            Number(service.tier) === 1
              ? 'warning'
              : 'neutral'
          }
        >

          <EvidenceField
            label="Criticality"
            value={
              service.tier != null
                ? `Tier ${service.tier}`
                : null
            }
          />

          <EvidenceField
            label="Service type"
            value={service.serviceType}
          />

          <EvidenceField
            label="Metadata status"
            value={service.metadataStatus}
          />

          <EvidenceField
            label="Owner"
            value={
              service.owner?.displayName ||
              service.owner?.name ||
              (
                typeof service.owner === 'string'
                  ? service.owner
                  : null
              )
            }
          />

          <EvidenceField
            label="Associated incidents"
            value={service.affectedIncidentKeys}
          />

          {service.description && (

            <EvidenceDetails
              title="Service description"
              text={service.description}
            />

          )}

          <EvidenceDetails
            title="Service registry evidence"
            data={service}
          />

        </EvidenceCard>

      ))}


      {dependencies && (

        <EvidenceCard title="Infrastructure dependencies">

          <EvidenceField
            label="Collection"
            value={dependencies.status}
          />

          <EvidenceField
            label="Registry objects"
            value={dependencies.statistics?.registryObjects}
          />

          <EvidenceField
            label="Matched services"
            value={dependencies.statistics?.matchedServices}
          />

          {(dependencies.relationships || [])
            .map(dependency => (

              <EvidenceDetails
                key={dependency.id}

                title={
                  `${dependency.sourceName} → ${dependency.targetName}`
                }
              >

                <EvidenceField
                  label="Relationship"
                  value="Depends on"
                />

                <EvidenceField
                  label="Source"
                  value="Assets Software Registry"
                />

                <EvidenceField
                  label="Source object"
                  value={dependency.evidence?.sourceObjectKey}
                />

                <EvidenceField
                  label="Target object"
                  value={dependency.evidence?.targetObjectKey}
                />

                <EvidenceDetails
                  title="Dependency evidence"
                  data={dependency.evidence}
                />

              </EvidenceDetails>

            ))}

          <EvidenceDetails
            title="Collection warnings"
            data={dependencies.warnings || []}
          />

        </EvidenceCard>

      )}

    </>
  );

}