import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';
import { StatusLozenge } from './StructuredData';

import {
  describeIssueLink,
  formatDate,
  humanizeKey
} from '../../utils/evidenceFormat';


/**
 * One linked issue as a readable card: the link in words, the target's
 * status, type and priority.
 */
function LinkedIssue({ link, changeKey }) {

  const target = link.target || {};

  const facts = [
    target.issueType,
    target.priority ? `${target.priority} priority` : null
  ].filter(Boolean).join(' · ');

  return (

    <div className="cl-link-card">

      <div className="cl-link-card-head">

        <span className="cl-link-relationship">
          {link.relationship || 'relates to'}
        </span>

        <span className="cl-link-key">{target.key}</span>

        <StatusLozenge status={target.status} />

      </div>

      <p className="cl-link-summary">
        {target.summary || 'Untitled issue'}
      </p>

      <p className="cl-link-explanation">
        {describeIssueLink(link.relationship, changeKey, target.key)}
        {facts ? ` ${facts}.` : ''}
      </p>

    </div>

  );

}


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
          label="Linked issues"
          value={jira.relationships?.linkedIssues?.length ?? 0}
        />

        <EvidenceField
          label="Subtasks"
          value={jira.relationships?.subtasks?.length ?? 0}
        />

        {(jira.relationships?.linkedIssues || []).length === 0 && (

          <p className="cl-evidence-text cl-evidence-muted">
            This change has no linked issues.
          </p>

        )}

        {(jira.relationships?.linkedIssues || []).map(link => (

          <LinkedIssue
            key={link.id || `${link.relationship}-${link.target?.key}`}
            link={link}
            changeKey={jira.issue.key}
          />

        ))}

        {jira.relationships?.parent && (

          <EvidenceField
            label="Parent issue"
            value={`${jira.relationships.parent.key} — ${jira.relationships.parent.summary || ''}`}
          />

        )}

        {(jira.relationships?.subtasks || []).length > 0 && (

          <EvidenceDetails
            title={`${jira.relationships.subtasks.length} ${jira.relationships.subtasks.length === 1 ? 'subtask' : 'subtasks'}`}
            data={jira.relationships.subtasks}
          />

        )}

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
                  title="More issue details"
                  data={{
                    issueType: issue.issueType,
                    priority: issue.priority,
                    resolution: issue.resolution,
                    createdAt: issue.createdAt,
                    resolvedAt: issue.resolvedAt,
                    labels: issue.labels,
                    components: (issue.components || []).map(component => component?.name || component)
                  }}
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
            .map(([name, result]) => {

              const items = result.items || [];

              const label = humanizeKey(name);

              // Unavailable or empty resource types are one line each, so
              // the card is not a stack of empty sections.
              if (items.length === 0) {
                return (
                  <EvidenceField
                    key={name}
                    label={label}
                    value={
                      result.items === null || result.status === 'failed'
                        ? 'Could not be collected'
                        : 'None linked'
                    }
                  />
                );
              }

              return (
                <EvidenceDetails
                  key={name}
                  title={`${label} (${items.length})`}
                  data={items}
                />
              );

            })}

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

        {(jira.comments?.items || []).length > 0 && (

          <EvidenceDetails
            title={`Read ${jira.comments.items.length} comments`}
          >

            {jira.comments.items.map((comment, index) => (

              <div
                key={comment.id || index}
                className="cl-comment"
              >

                <div className="cl-comment-meta">
                  <strong>{comment.author?.displayName || comment.author || 'Unknown author'}</strong>
                  {comment.createdAt && (
                    <span>{formatDate(comment.createdAt)}</span>
                  )}
                </div>

                <p className="cl-evidence-text">
                  {comment.body || comment.text || 'No text.'}
                </p>

              </div>

            ))}

          </EvidenceDetails>

        )}

      </EvidenceCard>

    </>
  );

}