import React, { useMemo } from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import {
  selectMitigationTracker,
  historyLabel
} from '../../utils/mitigationSelectors';


function limitationText(limitation) {

  return typeof limitation === 'string' ? limitation : limitation?.message;

}


/**
 * Evidence section for S1 — Mitigation Management: the approved plan
 * record, every action record with its Jira work and history, how each
 * risk is covered by the plan, and the change history. Read only; plan
 * changes are made from the Overview card.
 */
export default function MitigationEvidence({ mitigation, remediation }) {

  const model = useMemo(
    () => selectMitigationTracker(mitigation, remediation),
    [mitigation, remediation]
  );

  if (model.status !== 'approved') {
    return (
      <EvidenceEmpty
        title={model.status === 'not-approved' ? 'No approved mitigation plan' : 'Mitigation plan unavailable'}
        description={model.status === 'not-approved'
          ? 'No mitigation plan has been approved for this change yet. Review and approve the proposed plan from the Overview tab.'
          : model.message}
      />
    );
  }

  return (

    <>

      <EvidenceCard title="Approved plan" subtitle={model.headline}>
        <EvidenceField label="Stage" value={model.stageLabel} />
        <EvidenceField label="Approved" value={model.approvedAt} />
        <EvidenceField label="Progress" value={`${model.progressDone} of ${model.progressTotal} planned actions done`} />
        <EvidenceField label="Plan ID" value={model.planId} />
      </EvidenceCard>


      <EvidenceCard title="Action records" subtitle="Done means the Jira work is finished; the outcome is verified separately before release.">

        {model.items.map(item => (

          <EvidenceDetails key={item.actionId} title={`${item.order}. ${item.title} · ${item.statusLabel}`}>

            <EvidenceField label="Priority" value={item.priorityLabel} />
            <EvidenceField label="Decision" value={item.decision === 'dropped' ? `Dropped: ${item.dropReason}` : 'Planned'} />
            <EvidenceField label="Owner" value={item.ownerName} fallback="No owner" />
            <EvidenceField label="Due" value={item.dueDate} fallback="No due date" />
            <EvidenceField label="Done when" value={item.completionCriteria} />
            {item.expectedEvidence && <EvidenceField label="Evidence to attach" value={item.expectedEvidence} />}
            <EvidenceField
              label="Jira work"
              value={item.work
                ? `${item.work.issueKey}${item.work.jiraStatus ? ` (${item.work.jiraStatus})` : ''}${item.work.mode === 'linked' ? ' · linked existing issue' : item.work.kind === 'linked-task' ? ' · linked task' : ' · subtask'}`
                : null}
              fallback="Not tracked in Jira"
            />
            {item.riskTitles.length > 0 && <EvidenceField label="Mitigates" value={item.riskTitles.join('; ')} />}
            {!item.stillProposed && <EvidenceField label="Note" value="The risk behind this action is no longer found in the current context." />}

          </EvidenceDetails>

        ))}

      </EvidenceCard>


      <EvidenceCard title="Risk coverage" subtitle="How each risk in the plan is being handled.">

        {model.riskCoverage.length === 0 && <p className="cl-evidence-text">No risks in the current plan.</p>}

        <ul className="cl-evidence-sentences">
          {model.riskCoverage.map(risk => (
            <li key={risk.riskId}>
              <span className={`cl-tone-${risk.tone}`}>{risk.coverageLabel}</span>: {risk.title}
              {risk.coverage === 'accepted' && risk.dropReasons.filter(Boolean).length > 0 ? ` (${risk.dropReasons.filter(Boolean).join('; ')})` : ''}
            </li>
          ))}
        </ul>

      </EvidenceCard>


      {model.history.length > 0 && (

        <EvidenceCard title="History" subtitle="Latest changes first.">
          <ul className="cl-evidence-sentences">
            {model.history.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                {new Date(entry.at).toLocaleString()} · {historyLabel(entry)}
                {entry.actionId ? ` · ${model.items.find(item => item.actionId === entry.actionId)?.title || 'action'}` : ''}
                {entry.detail ? ` · ${entry.detail}` : ''}
              </li>
            ))}
          </ul>
        </EvidenceCard>

      )}


      {model.limitations.length > 0 && (

        <EvidenceCard title="Limitations">
          <ul className="cl-evidence-sentences">
            {model.limitations.map(item => <li key={item.id || limitationText(item)}>{limitationText(item)}</li>)}
          </ul>
        </EvidenceCard>

      )}

    </>

  );

}
