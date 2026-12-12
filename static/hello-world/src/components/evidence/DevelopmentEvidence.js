import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import { formatPrimitive } from '../../utils/evidenceFormat';
import EvidenceEmpty from './EvidenceEmpty';


export default function DevelopmentEvidence({ snapshot }) {

  const development =
    snapshot?.context?.developmentContext;

  if (!development) {

    return (
      <EvidenceEmpty
        title="Development context unavailable"
        status={
          snapshot?.sources?.developmentContext?.status
        }
      />
    );

  }

  const statistics = development.statistics || {};

  return (
    <>

      <EvidenceCard
        title="Development summary"
        subtitle="Engineering development context"
      >

        <EvidenceField
          label="Collection"
          value={development.status}
        />

        <EvidenceField
          label="Issues queried"
          value={statistics.issuesQueried}
        />

        <EvidenceField
          label="Pull requests"
          value={statistics.pullRequests}
        />

        <EvidenceField
          label="Open pull requests"
          value={statistics.openPullRequests}
        />

        <EvidenceField
          label="Merged pull requests"
          value={statistics.mergedPullRequests}
        />

        <EvidenceField
          label="Repositories"
          value={statistics.repositories}
        />

      </EvidenceCard>


      {(development.pullRequests || []).length === 0 && (

        <EvidenceEmpty
          title="No accessible pull requests discovered"
          status={development.status}
        />

      )}


      {(development.pullRequests || []).map(pr => (

        <EvidenceCard
          key={pr.id}

          title={pr.title || 'Untitled pull request'}

          subtitle={
            `${pr.displayId ? `PR #${pr.displayId}` : 'Pull request'} · ${
              formatPrimitive(pr.status) || 'Status unknown'
            }`
          }
        >

          <EvidenceField
            label="Provider"
            value={pr.provider?.name}
          />

          <EvidenceField
            label="Linked issues"
            value={pr.linkedIssues}
          />

          <EvidenceField
            label="Reviewers"
            value={
              Array.isArray(pr.reviewers)
                ? pr.reviewers.length
                : null
            }
          />

          <EvidenceField
            label="Approvals"
            value={
              Array.isArray(pr.reviewers)
                ? pr.reviewers.filter(
                    reviewer =>
                      reviewer.approvalStatus === 'APPROVED'
                  ).length
                : null
            }
          />

          <EvidenceField
            label="Comments"
            value={pr.commentCount}
          />

          <EvidenceField
            label="Tasks"
            value={pr.tasksCount}
          />

          <EvidenceField
            label="Updated"
            value={pr.lastUpdatedAt}
          />

          <EvidenceDetails
            title="Pull request description"
            text={pr.description || ''}
          />

          <EvidenceDetails
            title="Complete pull request evidence"
            data={pr}
          />

        </EvidenceCard>

      ))}


      <EvidenceCard title="Repository information">

        {(development.repositories || [])
          .map(repository => (

            <EvidenceDetails
              key={repository.id}
              title={
                repository.name ||
                'Repository identifier'
              }
              data={repository}
            />

          ))}

      </EvidenceCard>


      <EvidenceDetails
        title="Issue-level collection details"
        data={development.issueCollections || []}
      />

      <EvidenceDetails
        title="Collection warnings"
        data={development.warnings || []}
      />

    </>
  );

}