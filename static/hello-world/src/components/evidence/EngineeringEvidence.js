import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';


export default function EngineeringEvidence({ snapshot }) {

  const jira = snapshot?.context?.jira;
  const teamwork = snapshot?.context?.teamworkGraph;
  const traversal = snapshot?.context?.dependencyTraversal;
  const issueGraph = snapshot?.context?.issueGraph;

  if (!jira) {
    return (
      <EvidenceEmpty
        title="Engineering context unavailable"
        status={snapshot?.sources?.jira?.status}
      />
    );
  }

  return (
    <>

      {/* Root issue */}

      <EvidenceCard
        title={`${jira.issue.key} — ${jira.issue.summary}`}
        subtitle="Current engineering change"
      >

        <EvidenceField
          label="Status"
          value={jira.issue.status}
        />

        <EvidenceField
          label="Priority"
          value={jira.issue.priority}
        />

        <EvidenceField
          label="Project"
          value={jira.project?.name}
        />

        <EvidenceField
          label="Assignee"
          value={jira.people?.assignee?.displayName}
        />

        <EvidenceField
          label="Reporter"
          value={jira.people?.reporter?.displayName}
        />

        <EvidenceField
          label="Labels"
          value={jira.labels}
        />

        <EvidenceField
          label="Components"
          value={(jira.components || []).map(c => c.name)}
        />

        <EvidenceField
          label="Fix versions"
          value={(jira.releases?.fixVersions || [])
            .map(v => v.name)}
        />

        <EvidenceField
          label="Created"
          value={jira.issue.createdAt}
        />

        <EvidenceField
          label="Updated"
          value={jira.issue.updatedAt}
        />

        <EvidenceDetails
          title="Issue description"
          text={jira.issue.description || ''}
        />

      </EvidenceCard>


      {/* Issue relationships */}

      <EvidenceCard title="Issue relationships">

        <EvidenceField
          label="Parent"
          value={jira.relationships?.parent?.key}
          fallback="None"
        />

        <EvidenceField
          label="Subtasks"
          value={jira.relationships?.subtasks?.length}
        />

        <EvidenceField
          label="Linked issues"
          value={jira.relationships?.linkedIssues?.length}
        />

        {(jira.relationships?.linkedIssues || [])
          .map(link => (

            <EvidenceDetails
              key={link.id}
              title={
                `${link.relationship} ${link.target?.key} — ${
                  link.target?.summary || ''
                }`
              }
              data={link}
            />

          ))}

        <EvidenceDetails
          title="Structural relationship evidence"
          data={jira.relationships}
        />

      </EvidenceCard>


      {/* Dependency traversal */}

      {traversal && (

        <EvidenceCard
          title="Dependency discovery"
          subtitle="Multi-hop engineering relationships"
        >

          <EvidenceField
            label="Collection status"
            value={traversal.status}
          />

          <EvidenceField
            label="Directly connected"
            value={traversal.statistics?.directIssues}
          />

          <EvidenceField
            label="Indirectly connected"
            value={traversal.statistics?.indirectIssues}
          />

          <EvidenceField
            label="Relationships"
            value={traversal.statistics?.totalRelationships}
          />

          <EvidenceField
            label="Maximum depth"
            value={traversal.statistics?.maximumDepthReached}
          />

          <EvidenceField
            label="API requests"
            value={traversal.statistics?.requestsMade}
          />

          {(traversal.issues || [])
            .filter(issue => issue.depth > 0)
            .map(issue => (

              <EvidenceDetails
                key={issue.key}
                title={`${issue.key} — ${issue.summary}`}
              >

                <EvidenceField
                  label="Status"
                  value={issue.status}
                />

                <EvidenceField
                  label="Depth"
                  value={issue.depth}
                />

                <EvidenceField
                  label="Discovery path"
                  value={issue.path?.join(' → ')}
                />

                <EvidenceField
                  label="Collection"
                  value={issue.collectionStatus}
                />

                <EvidenceDetails
                  title="Issue evidence"
                  data={issue}
                />

              </EvidenceDetails>

            ))}

        </EvidenceCard>

      )}


      {/* Teamwork Graph */}

      {teamwork && (

        <EvidenceCard
          title="Engineering ownership"
          subtitle="Teamwork Graph"
        >

          <EvidenceField
            label="Collection status"
            value={teamwork.status}
          />

          <EvidenceField
            label="Engineering owner"
            value={teamwork.ownership?.displayName}
          />

          <EvidenceField
            label="Associated teams"
            value={(teamwork.ownership?.teams || [])
              .map(team => team.name)}
          />

          <EvidenceField
            label="Assigned work"
            value={teamwork.assignedWork?.length}
          />

          <EvidenceDetails
            title="Assigned work items"
            data={teamwork.assignedWork || []}
          />

        </EvidenceCard>

      )}


      {/* Connected engineering resources */}

      {issueGraph && (

        <EvidenceCard title="Connected engineering resources">

          {Object.entries(issueGraph.relationships || {})
            .map(([name, result]) => (

              <EvidenceDetails
                key={name}
                title={`${name} — ${
                  result.items?.length ?? 'Unavailable'
                }`}
              >

                <EvidenceField
                  label="Collection"
                  value={result.status}
                />

                <EvidenceField
                  label="Complete"
                  value={result.complete}
                />

                <EvidenceDetails
                  title="Resource evidence"
                  data={result}
                />

              </EvidenceDetails>

            ))}

        </EvidenceCard>

      )}


      {/* Discussions */}

      <EvidenceCard title="Discussions">

        <EvidenceField
          label="Comments retrieved"
          value={jira.comments?.items?.length}
        />

        <EvidenceField
          label="Total comments"
          value={jira.comments?.total}
        />

        <EvidenceField
          label="Collection status"
          value={jira.comments?.status}
        />

        <EvidenceDetails
          title="Discussion evidence"
          data={jira.comments?.items || []}
        />

      </EvidenceCard>

    </>
  );

}