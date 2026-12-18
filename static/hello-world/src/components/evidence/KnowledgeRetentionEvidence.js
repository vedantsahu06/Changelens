import React, { useMemo } from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import {
  selectKnowledge,
  proofLine
} from '../../utils/knowledgeSelectors';


function historyEventLabel(event) {

  if (event === 'retained') return 'Retained';

  if (event === 'updated') return 'Updated';

  if (event === 'withdrawn') return 'Withdrawn';

  return event;

}


/**
 * Evidence section for S3 — Knowledge Retention: the retained mitigation
 * and verification records of this change, retained outcomes from earlier
 * changes that are visible to the current user with their provenance, the
 * connections to retained historical knowledge, the audit history and the
 * limitations. Read only.
 */
export default function KnowledgeRetentionEvidence({ knowledge, mitigation }) {

  const model = useMemo(
    () => selectKnowledge(knowledge, mitigation),
    [knowledge, mitigation]
  );

  if (model.status !== 'active') {
    return (
      <EvidenceEmpty
        title={model.status === 'inactive' ? 'Nothing retained yet' : 'Knowledge retention unavailable'}
        description={model.message}
      />
    );
  }

  const allRecords = [
    ...model.pending,
    ...model.retained,
    ...model.needsReview
  ];

  return (

    <>

      <EvidenceCard title="Knowledge retention status" subtitle={model.headline}>
        <EvidenceField label="Stage" value={model.stageLabel} />
        <EvidenceField label="Verified outcomes" value={String(model.verified)} />
        <EvidenceField label="Retained for future changes" value={`${model.retainedCount} of ${model.verified}`} />
        <EvidenceField label="Awaiting sign-off" value={String(model.awaiting)} />
        <EvidenceField label="Needing review" value={String(model.needsReviewCount)} />
        <EvidenceField
          label="Retained outcomes from earlier changes"
          value={`${model.sharedCount} visible${model.relevantSharedCount ? ` · ${model.relevantSharedCount} relate to this change` : ''}`}
        />
      </EvidenceCard>


      <EvidenceCard
        title="Retained mitigation and verification records"
        subtitle="Each record keeps who verified the outcome with proof, who signed it off for reuse, and the retained lesson."
      >
        {allRecords.length === 0 && (
          <p className="cl-evidence-text">No outcome of this change is verified yet, so there is nothing to retain.</p>
        )}

        {allRecords.map(item => (
          <EvidenceDetails
            key={`${item.actionId}-${item.retentionState}`}
            title={`${item.title} · ${item.stateLabel || item.retentionState}`}
          >
            <EvidenceField label="Jira work" value={item.work?.issueKey || item.verification?.workKey || null} />
            <EvidenceField label="Done when" value={item.completionCriteria} fallback="Not recorded" />
            {item.riskTitles?.length > 0 && <EvidenceField label="Risks" value={item.riskTitles.join('; ')} />}

            {item.verification && (
              <>
                <EvidenceField
                  label="Verified by"
                  value={`${item.verification.by?.displayName || 'a team member'}${item.verification.selfVerified ? ' (assignee of the work)' : ''}`}
                />
                <EvidenceField label="Verified at" value={item.verification.at ? new Date(item.verification.at).toLocaleString() : null} />
                {item.verification.note && <EvidenceField label="Verification note" value={item.verification.note} />}
                <EvidenceField
                  label="Proof"
                  value={(item.verification.proofs || []).length > 0
                    ? item.verification.proofs.map(proofLine).join('; ')
                    : null}
                  fallback="None"
                />
              </>
            )}

            {item.retainedLine && <EvidenceField label="Retained" value={item.retainedLine} />}
            {item.retained?.signOff?.at && (
              <EvidenceField
                label="Signed off"
                value={`${new Date(item.retained.signOff.at).toLocaleString()}${item.retained.signOff.by?.displayName ? ` by ${item.retained.signOff.by.displayName}` : ''}`}
              />
            )}
            {item.retained?.lesson && <EvidenceField label="Lesson" value={item.retained.lesson} />}
            {item.previousRetained && (
              <EvidenceField
                label="Earlier retained copy"
                value={`${item.updatedLine}${item.previousRetained.lesson ? ` · Lesson: ${item.previousRetained.lesson}` : ''}`}
              />
            )}
            {item.withdrawn && (
              <EvidenceField
                label="Withdrawn"
                value={`${item.withdrawn.at ? new Date(item.withdrawn.at).toLocaleString() : ''}${item.withdrawn.by?.displayName ? ` by ${item.withdrawn.by.displayName}` : ''}${item.withdrawn.reason ? `: ${item.withdrawn.reason}` : ''}`}
              />
            )}
            {item.reason && <EvidenceField label="Why review" value={item.reason} />}
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      <EvidenceCard
        title="Retained outcomes from earlier changes"
        subtitle="Only outcomes from changes the current user can open in Jira are shown. They are evidence to consider, not proof they apply to this change."
      >
        {model.outcomes.length === 0 && (
          <p className="cl-evidence-text">No retained verified outcome from another change is visible to you right now.</p>
        )}

        {model.outcomes.map(outcome => (
          <EvidenceDetails
            key={outcome.outcomeId}
            title={`${outcome.sourceIssueKey}: ${outcome.actionTitle}`}
          >
            <EvidenceField label="Source change" value={`${outcome.sourceIssueKey}${outcome.sourceIssueSummary ? ` · ${outcome.sourceIssueSummary}` : ''}`} />
            <EvidenceField label="Why it relates" value={outcome.relevanceLabel} />
            <EvidenceField label="Done when" value={outcome.completionCriteria} fallback="Not recorded" />
            <EvidenceField label="Lesson" value={outcome.lesson} fallback="None recorded" />
            <EvidenceField
              label="Verification"
              value={`${outcome.verifiedLine || 'Verified with proof'}${outcome.verification?.selfVerified ? ' (assignee of the work)' : ''}${outcome.verification?.proofCount ? ` · ${outcome.verification.proofCount} proof item(s): ${(outcome.verification.proofKinds || []).join(', ')}` : ''}`}
            />
            <EvidenceField label="Retained" value={outcome.retainedLine} fallback="Not recorded" />
          </EvidenceDetails>
        ))}
      </EvidenceCard>


      {model.connections.length > 0 && (
        <EvidenceCard
          title="Connections to retained historical knowledge"
          subtitle="Where the source change of a retained outcome is already an entity in this context graph."
        >
          <ul className="cl-evidence-sentences">
            {model.connections.filter(connection => connection.inContextGraph).map(connection => (
              <li key={connection.outcomeId}>
                {connection.sourceIssueKey}
                {(connection.sharedMechanismLabels?.length || connection.sharedMechanisms?.length) > 0
                  ? ` · shared mechanisms: ${(connection.sharedMechanismLabels || connection.sharedMechanisms).join(', ')}`
                  : ''}
              </li>
            ))}
          </ul>
          {model.connections.every(connection => !connection.inContextGraph) && (
            <p className="cl-evidence-text">No retained outcome comes from an issue already present in this context graph; see the retained outcomes above.</p>
          )}
        </EvidenceCard>
      )}


      {model.history.length > 0 && (
        <EvidenceCard title="Retention history" subtitle="Latest first. Withdrawn entries stay in the audit trail.">
          <ul className="cl-evidence-sentences">
            {model.history.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                {new Date(entry.at).toLocaleString()} · {historyEventLabel(entry.event)} · {entry.title}
                {entry.by?.displayName ? ` · ${entry.by.displayName}` : ''}
                {entry.reason ? ` · ${entry.reason}` : ''}
              </li>
            ))}
          </ul>
        </EvidenceCard>
      )}


      {model.limitations.length > 0 && (
        <EvidenceCard title="Limitations">
          <ul className="cl-evidence-sentences">
            {model.limitations.map(text => <li key={text}>{text}</li>)}
          </ul>
        </EvidenceCard>
      )}

    </>

  );

}
