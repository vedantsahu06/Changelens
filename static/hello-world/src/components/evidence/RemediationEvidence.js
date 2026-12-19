import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import {
  priorityLabelFor,
  STATUS_LABELS,
  COVERAGE_LABELS,
  RISK_LABELS,
  SOURCE_LABELS,
  BASIS_LABELS,
  VERDICT_LABELS,
  EFFORT_LABELS,
  selectPlanPhases
} from '../../utils/remediationSelectors';


const PHASE_TONE = {
  'before-release': 'warning',
  'during-release': 'neutral',
  'after-release': 'neutral',
  done: 'neutral'
};


function limitationText(limitation) {

  return typeof limitation === 'string' ? limitation : limitation?.message;

}


function ActionDetails({ action, risksById }) {

  const mitigated = (action.mitigates || [])
    .map(id => risksById.get(id))
    .filter(Boolean);

  return (

    <EvidenceDetails
      title={`${action.rank}. ${action.title} · ${priorityLabelFor(action)} · ${STATUS_LABELS[action.status] || action.status}`}
    >

      <p className="cl-evidence-text">{action.description}</p>

      {(action.steps || []).length > 0 && (

        <ol className="cl-evidence-list">
          {action.steps.map(step => (
            <li key={step}>{step}</li>
          ))}
        </ol>

      )}

      <EvidenceField label="Done when" value={action.completionCriteria} />

      <EvidenceField label="Evidence needed" value={action.expectedEvidence} />

      <EvidenceField
        label="Suggested owner"
        value={action.owner ? `${action.owner.displayName || 'Unknown user'} (${action.owner.basis})` : null}
        fallback="Not suggested; assign when approving the plan"
      />

      {(action.stakeholders || []).length > 0 && (
        <EvidenceField
          label="Also involve"
          value={action.stakeholders.map(person => `${person.displayName || 'Unknown user'} (${person.basis})`)}
        />
      )}

      {(action.trackedBy || []).length > 0 && (
        <EvidenceField
          label="Existing Jira work"
          value={action.trackedBy.map(item => `${item.key} (${item.status || 'status unknown'})`)}
        />
      )}

      {mitigated.length > 0 && (
        <SentenceList
          label="Mitigates"
          items={mitigated.map(risk => `${risk.title} (${RISK_LABELS[risk.severity] || risk.severity})`)}
        />
      )}

      <EvidenceField label="Basis" value={BASIS_LABELS[action.basis] || action.basis} />

      {(action.historicalBasis || []).length > 0 && (
        <EvidenceField label="Historical records" value={action.historicalBasis} />
      )}

      {action.quotedLesson && (
        <EvidenceField label="Quoted lesson" value={action.quotedLesson} />
      )}

      {action.link && (
        <EvidenceField label="Page" value={action.link} />
      )}

      <EvidenceField label="Effort" value={EFFORT_LABELS[action.effort] || action.effort} />

      {(action.priority?.reasons || []).length > 0 && (
        <SentenceList label="Why this priority" items={action.priority.reasons} />
      )}

      {(action.cautions || []).length > 0 && (
        <ul className="cl-evidence-list cl-evidence-muted">
          {action.cautions.map(caution => (
            <li key={caution}>{caution}</li>
          ))}
        </ul>
      )}

    </EvidenceDetails>

  );

}


// A labelled list of sentences (one bullet each), so separate points are
// never joined into one string.
function SentenceList({ label, items }) {

  return (

    <div className="cl-evidence-field">

      <span className="cl-evidence-field-label">{label}</span>

      <ul className="cl-evidence-field-value cl-evidence-sentences">
        {items.map(item => (
          <li key={item}>{item}</li>
        ))}
      </ul>

    </div>

  );

}


function StrategyDetails({ strategy }) {

  const suffix = strategy.available
    ? strategy.kind === 'complement'
      ? 'use alongside a fix'
      : `score ${strategy.score} · confidence ${strategy.confidence} · effort ${strategy.effort}`
    : 'not available';

  return (

    <EvidenceDetails
      title={`${strategy.recommended ? '★ ' : ''}${strategy.name} · ${suffix}`}
    >

      {!strategy.available && (
        <p className="cl-evidence-text">{strategy.unavailableReason}</p>
      )}

      {(strategy.mechanismPlan || []).length > 0 && (

        <ul className="cl-evidence-list">
          {strategy.mechanismPlan.map(item => (
            <li key={item.mechanism}>
              <strong>{item.label}:</strong>{' '}
              {item.description}
            </li>
          ))}
        </ul>

      )}

      {(strategy.pros || []).length > 0 && (
        <SentenceList label="Strengths" items={strategy.pros} />
      )}

      {(strategy.cons || []).length > 0 && (
        <SentenceList label="Watch out for" items={strategy.cons} />
      )}

    </EvidenceDetails>

  );

}


/**
 * Evidence view for M4 — Remediation Intelligence.
 *
 * Shows the backend plan exactly as produced: the recommended approach
 * and how the strategies compare, the prioritised actions by phase with
 * their rationale, previous fixes ranked by compatibility, approaches to
 * avoid, how each risk is covered, and the limitations.
 */
export default function RemediationEvidence({ remediation }) {

  const status = remediation?.status;

  if (status === 'loading' || status === 'idle') {

    return (
      <EvidenceEmpty
        title="Planning mitigations"
        description="The plan is built from the blast radius and incident history once the context snapshot is saved."
      />
    );

  }

  const result = remediation?.result;

  if (!result) {

    return (
      <EvidenceEmpty
        title="Remediation planning unavailable"
        description={remediation?.error}
      />
    );

  }

  const summary = result.summary || {};

  const data = result.data || {};

  const risks = data.risks || [];

  const risksById = new Map(risks.map(risk => [risk.id, risk]));

  const strategies = data.strategies || [];

  const phases = selectPlanPhases(result);

  const fixes = data.historicalFixes || [];

  const avoid = data.approachesToAvoid || [];

  const plan = data.mitigationPlan;


  return (
    <>

      <EvidenceCard
        title="Mitigation plan summary"
        subtitle={result.status === 'completed' ? 'All inputs available' : 'Some inputs were incomplete'}
      >

        <p className="cl-evidence-text">{summary.headline}</p>

        <EvidenceField label="Remaining risk" value={RISK_LABELS[summary.residualRisk] || summary.residualRisk} />

        <EvidenceField label="Risks found" value={summary.risksIdentified ?? 0} />

        <EvidenceField label="Not yet addressed" value={summary.unaddressedRisks ?? 0} />

        <EvidenceField label="Work under way" value={summary.inProgressRisks ?? 0} />

        <EvidenceField label="Covered by completed work" value={summary.addressedRisks ?? 0} />

        <EvidenceField label="Must do before release" value={summary.mustDoBeforeRelease ?? summary.actionsByPriority?.P1 ?? 0} />

        {summary.mustDoDuringRollout > 0 && (
          <EvidenceField label="Must do during rollout" value={summary.mustDoDuringRollout} />
        )}

        <EvidenceField label="Should do" value={summary.actionsByPriority?.P2 ?? 0} />

        <EvidenceField label="Follow-up" value={summary.actionsByPriority?.P3 ?? 0} />

        {plan && (
          <p className="cl-evidence-text cl-evidence-muted">
            {plan.approvalNote}
          </p>
        )}

      </EvidenceCard>


      {strategies.length > 0 && (

        <EvidenceCard
          title="Remediation strategies"
          subtitle={data.strategyRationale}
        >

          {strategies.map(strategy => (
            <StrategyDetails key={strategy.id} strategy={strategy} />
          ))}

          <p className="cl-evidence-text cl-evidence-muted">
            Scores rank the options; they are not probabilities of success.
          </p>

        </EvidenceCard>

      )}


      {phases.map(phase => (

        <EvidenceCard
          key={phase.id}
          title={`${phase.title} (${phase.actions.length})`}
          subtitle={phase.description}
          tone={PHASE_TONE[phase.id] || 'neutral'}
        >

          {phase.actions.map(action => (
            <ActionDetails key={action.id} action={action} risksById={risksById} />
          ))}

        </EvidenceCard>

      ))}


      {fixes.length > 0 && (

        <EvidenceCard
          title="Previous fixes ranked by compatibility"
          subtitle="How well each past fix fits this change"
        >

          {fixes.map(fix => (

            <EvidenceDetails
              key={fix.key}
              title={`${fix.key} · ${VERDICT_LABELS[fix.verdict] || fix.verdict} · compatibility ${fix.compatibility}`}
            >

              <p className="cl-evidence-text">{fix.summary}</p>

              <EvidenceField label="Recorded fix" value={fix.fixStatement} fallback="Not recorded" />

              {(fix.pullRequests || []).length > 0 && (
                <EvidenceField
                  label="Implementation"
                  value={fix.pullRequests.map(pullRequest => `${pullRequest.title || 'Pull request'}${pullRequest.status ? ` (${pullRequest.status})` : ''}`)}
                />
              )}

              <SentenceList label="Why" items={fix.reasons || []} />

              {(fix.cautions || []).length > 0 && (
                <SentenceList label="Cautions" items={fix.cautions} />
              )}

            </EvidenceDetails>

          ))}

        </EvidenceCard>

      )}


      {avoid.length > 0 && (

        <EvidenceCard title="Approaches to avoid relying on" tone="warning">

          <ul className="cl-evidence-list">
            {avoid.map(item => (
              <li key={item.key}>
                <strong>{item.reason}.</strong> {item.guidance}
              </li>
            ))}
          </ul>

        </EvidenceCard>

      )}


      {risks.length > 0 && (

        <EvidenceCard
          title="How each risk is covered"
          subtitle="Every risk the upstream analyses found, with the actions that mitigate it"
        >

          {risks.map(risk => (

            <EvidenceDetails
              key={risk.id}
              title={`${risk.title} · ${RISK_LABELS[risk.severity] || risk.severity} · ${COVERAGE_LABELS[risk.status] || risk.status}`}
            >

              {risk.description && (
                <p className="cl-evidence-text">{risk.description}</p>
              )}

              <EvidenceField
                label="Found by"
                value={(risk.sources || [risk.source])
                  .map(source => SOURCE_LABELS[source] || source)
                  .join(', ')}
              />

              <EvidenceField
                label="Mitigated by"
                value={(risk.actionIds || []).map(id => (data.actions || []).find(action => action.id === id)?.title).filter(Boolean)}
              />

            </EvidenceDetails>

          ))}

        </EvidenceCard>

      )}


      {(result.limitations || []).length > 0 && (

        <EvidenceCard title="Limitations" tone="neutral">

          <ul className="cl-evidence-list">
            {result.limitations.map(item => (
              <li key={limitationText(item)}>{limitationText(item)}</li>
            ))}
          </ul>

        </EvidenceCard>

      )}

    </>
  );

}
