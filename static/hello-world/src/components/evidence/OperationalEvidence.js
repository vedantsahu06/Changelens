import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


function NativeJsmEvidence({ nativeJsm }) {

  if (!nativeJsm) {
    return (
      <EvidenceEmpty
        title="Native JSM evidence unavailable"
      />
    );
  }

  return (
    <EvidenceDetails title="Operational lifecycle and SLA evidence">

      <EvidenceField
        label="Collection"
        value={nativeJsm.status}
      />

      <EvidenceField
        label="Request type ID"
        value={nativeJsm.request?.requestTypeId}
      />

      <EvidenceField
        label="Service desk ID"
        value={nativeJsm.request?.serviceDeskId}
      />

      <EvidenceField
        label="Resolution duration"
        value={
          nativeJsm.lifecycle?.resolutionDurationMinutes != null
            ? `${nativeJsm.lifecycle.resolutionDurationMinutes} minutes`
            : null
        }
      />

      <EvidenceField
        label="Complete status history"
        value={nativeJsm.lifecycle?.historyComplete}
      />

      <EvidenceField
        label="SLA metrics"
        value={nativeJsm.sla?.statistics?.totalMetrics}
      />

      <EvidenceField
        label="Breached metrics"
        value={nativeJsm.sla?.statistics?.breachedMetrics}
      />

      {(nativeJsm.sla?.metrics || []).map(metric => (

        <EvidenceDetails
          key={metric.id}
          title={metric.name}
        >

          <EvidenceField
            label="Breach status"
            value={metric.breachStatus}
          />

          <EvidenceField
            label="Completed cycles"
            value={metric.statistics?.completedCycles}
          />

          <EvidenceField
            label="Active cycle"
            value={Boolean(metric.ongoingCycle)}
          />

          <EvidenceField
            label="Breached cycles"
            value={metric.statistics?.breachedCycles}
          />

          <EvidenceDetails
            title="SLA cycle evidence"
            data={metric}
          />

        </EvidenceDetails>

      ))}

      <EvidenceDetails
        title="Incident status history"
        data={nativeJsm.lifecycle?.statusHistory || []}
      />

      <EvidenceDetails
        title="Collection warnings"
        data={nativeJsm.warnings || []}
      />

    </EvidenceDetails>
  );

}


export default function OperationalEvidence({ snapshot }) {

  const operational =
    snapshot?.context?.jiraServiceManagement;

  if (!operational) {

    return (
      <EvidenceEmpty
        title="Operational context unavailable"
        status={
          snapshot?.sources?.jiraServiceManagement?.status
        }
      />
    );

  }

  const statistics = operational.statistics || {};

  return (
    <>

      <EvidenceCard title="Operational summary">

        <EvidenceField
          label="Collection"
          value={operational.status}
        />

        <EvidenceField
          label="Incidents"
          value={statistics.incidents}
        />

        <EvidenceField
          label="Resolved"
          value={statistics.resolved}
        />

        <EvidenceField
          label="Unresolved"
          value={statistics.unresolved}
        />

        <EvidenceField
          label="Explicitly linked"
          value={statistics.explicitlyLinked}
        />

        <EvidenceField
          label="Native JSM enriched"
          value={statistics.nativeJsmCollected}
        />

        <EvidenceField
          label="Partial enrichments"
          value={statistics.nativeJsmPartial}
        />

        <EvidenceField
          label="Failed enrichments"
          value={statistics.nativeJsmFailed}
        />

        <EvidenceField
          label="SLA metrics"
          value={statistics.totalSlaMetrics}
        />

        <EvidenceField
          label="Incidents with observed SLA breaches"
          value={statistics.incidentsWithSlaBreaches}
        />

      </EvidenceCard>


      {(operational.incidents || []).length === 0 && (

        <EvidenceEmpty
          title="No incidents discovered"
          status={operational.status}
        />

      )}


      {(operational.incidents || []).map(incident => (

        <EvidenceCard
          key={incident.key}

          title={`${incident.key} — ${incident.summary}`}

          subtitle={incident.status || 'Status unknown'}

          tone={
            incident.statusCategory === 'done'
              ? 'neutral'
              : 'warning'
          }
        >

          <EvidenceField
            label="Priority"
            value={incident.priority}
          />

          <EvidenceField
            label="Severity"
            value={incident.severity}
          />

          <EvidenceField
            label="Resolution"
            value={incident.resolution}
          />

          <EvidenceField
            label="Resolved at"
            value={incident.resolvedAt}
          />

          <EvidenceField
            label="Linked engineering issues"
            value={incident.linkedIssues}
          />

          <EvidenceField
            label="Discovery relationship"
            value={incident.discovery?.relationship}
          />

          <EvidenceField
            label="Affected service references"
            value={incident.affectedServiceIds?.length}
          />

          <EvidenceDetails
            title="Incident description and mitigation evidence"
            text={incident.description || ''}
          />

          <NativeJsmEvidence
            nativeJsm={incident.nativeJsm}
          />

          <EvidenceDetails
            title="Affected service evidence"
            data={incident.affectedServices}
          />

          <EvidenceDetails
            title="All incident fields"
            data={incident}
            exclude={[
              'key',
              'summary',
              'description',
              'nativeJsm',
              'affectedServices',
              'relationships',
              'discovery'
            ]}
          />

        </EvidenceCard>

      ))}

    </>
  );

}