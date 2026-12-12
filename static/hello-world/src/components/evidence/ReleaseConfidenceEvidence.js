import React from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import {
  GATE_LABELS,
  PROGRESS_LABELS,
  SEVERITY_LABELS,
  SOURCE_LABELS,
  SCORE_MEANING,
  selectConditionGroups,
  describeReassessment
} from '../../utils/releaseConfidenceSelectors';


const GROUP_SUBTITLES = {
  blocker: 'An open must-do action in the mitigation plan covers each of these.',
  warning: 'Recommended to clear before release.',
  unknown: 'The evidence could not be checked. Missing evidence is not evidence of safety.',
  advisory: 'Low risk, or only rollout and follow-up work remains.',
  passed: 'Covered by completed work or already satisfied. Confirm completed work before approving.'
};

const STEP_STATUS = {
  proposed: 'Not started',
  'in-progress': 'Work under way',
  done: 'Completed work found'
};


function limitationText(limitation) {

  return typeof limitation === 'string' ? limitation : limitation?.message;

}


function ConditionDetails({ condition, dimensionLabels }) {

  return (

    <EvidenceDetails
      title={`${condition.title} · ${SEVERITY_LABELS[condition.severity] || condition.severity} · ${PROGRESS_LABELS[condition.progress] || condition.progress}`}
    >

      <p className="cl-evidence-text">{condition.reason}</p>

      {condition.description && (
        <p className="cl-evidence-text cl-evidence-muted">{condition.description}</p>
      )}

      <EvidenceField label="Status" value={GATE_LABELS[condition.gate] || condition.gate} />

      <EvidenceField label="Area" value={dimensionLabels.get(condition.dimension) || condition.dimension} />

      <EvidenceField label="Found by" value={SOURCE_LABELS[condition.source] || condition.source} />

      {condition.clearedBy && (
        <EvidenceField label="Cleared when" value={condition.clearedBy} />
      )}

      {(condition.actions || []).length > 0 && (

        <div className="cl-evidence-field">

          <span className="cl-evidence-field-label">Plan actions</span>

          <ul className="cl-evidence-field-value cl-evidence-sentences">
            {condition.actions.map(action => (
              <li key={action.id}>
                {action.rank ? `${action.rank}. ` : ''}{action.title} ({STEP_STATUS[action.status] || action.status})
                {action.owner ? ` · suggested owner ${action.owner}` : ''}
              </li>
            ))}
          </ul>

        </div>

      )}

    </EvidenceDetails>

  );

}


/**
 * Evidence view for M5 — Release Confidence.
 *
 * Shows the backend assessment exactly as produced: the verdict, how the
 * readiness score is calculated, the next steps, every condition grouped
 * by gate with the reason for its status and what clears it, the changes
 * since the previous assessment, the decision record and the limitations.
 */
export default function ReleaseConfidenceEvidence({ releaseConfidence }) {

  const status = releaseConfidence?.status;

  if (status === 'loading' || status === 'idle') {

    return (
      <EvidenceEmpty
        title="Assessing release readiness"
        description="The verdict is built from the blast radius, incident history and mitigation plan once the context snapshot is saved."
      />
    );

  }

  const result = releaseConfidence?.result;

  if (!result) {

    return (
      <EvidenceEmpty
        title="Release readiness unavailable"
        description={releaseConfidence?.error}
      />
    );

  }

  const summary = result.summary || {};

  const data = result.data || {};

  const dimensions = data.dimensions || [];

  const dimensionLabels = new Map(dimensions.map(dimension => [dimension.id, dimension.label]));

  const groups = selectConditionGroups(result);

  const reassessment = data.reassessment;

  const changes = describeReassessment(reassessment);


  return (
    <>

      <EvidenceCard
        title={`Verdict: ${summary.verdictLabel}`}
        subtitle={summary.verdictDescription}
        tone={summary.verdict === 'blocked' ? 'warning' : 'neutral'}
      >

        <p className="cl-evidence-text">{summary.headline}</p>

        <EvidenceField label="Readiness score" value={`${summary.readinessScore} / 100`} />

        <EvidenceField label="Blocking" value={summary.blockers ?? 0} />

        <EvidenceField label="Clear before release" value={summary.warnings ?? 0} />

        <EvidenceField label="Not verified" value={summary.unverified ?? 0} />

        <EvidenceField label="Advisory" value={summary.advisories ?? 0} />

        <EvidenceField label="Passed" value={summary.passed ?? 0} />

        <EvidenceField
          label="Risks in the mitigation plan"
          value={`${summary.risks?.total ?? 0} (${summary.risks?.open ?? 0} still open)`}
        />

        {(data.targetReleases || []).length > 0 && (
          <EvidenceField
            label="Target release"
            value={data.targetReleases.map(release => `${release.name}${release.released ? ' (released)' : ''}`)}
          />
        )}

        <p className="cl-evidence-text cl-evidence-muted">
          {data.decisionRecord?.note}
        </p>

      </EvidenceCard>


      <EvidenceCard
        title="How the readiness score is calculated"
        subtitle={SCORE_MEANING}
      >

        <ul className="cl-evidence-list">
          {dimensions.map(dimension => (
            <li key={dimension.id}>
              <strong>{dimension.label}</strong> (weight {dimension.weight}%): {dimension.completion}% complete,
              {' '}adds {dimension.contribution} points. {dimension.description}
              {dimension.conditions === 0 ? ' No risks were found in this area, so it counts as complete; this reflects what was found (for example a low blast radius), not finished work.' : ''}
            </li>
          ))}
        </ul>

        <p className="cl-evidence-text cl-evidence-muted">
          Each condition counts by its severity. Covered by completed work counts fully, work under way counts a quarter,
          and open or unverified conditions count nothing. Blockers decide the verdict regardless of the score.
        </p>

      </EvidenceCard>


      {(data.nextSteps || []).length > 0 && (

        <EvidenceCard
          title="Next steps"
          subtitle="The mitigation plan actions that clear the most serious conditions, in plan order"
          tone="warning"
        >

          <ol className="cl-evidence-list">
            {data.nextSteps.map(step => (
              <li key={step.actionId || step.title}>
                <strong>{step.title}</strong>
                {step.completionCriteria ? ` Done when: ${step.completionCriteria}` : ''}
                {` (${STEP_STATUS[step.status] || 'Not started'}; clears ${step.clears.length} condition${step.clears.length === 1 ? '' : 's'})`}
              </li>
            ))}
          </ol>

        </EvidenceCard>

      )}


      {groups.map(group => (

        <EvidenceCard
          key={group.gate}
          title={`${group.title} (${group.conditions.length})`}
          subtitle={GROUP_SUBTITLES[group.gate]}
          tone={group.gate === 'blocker' ? 'warning' : 'neutral'}
        >

          {group.conditions.map(condition => (
            <ConditionDetails
              key={condition.id}
              condition={condition}
              dimensionLabels={dimensionLabels}
            />
          ))}

        </EvidenceCard>

      ))}


      <EvidenceCard title="Changes since the previous assessment">

        {!reassessment && (
          <p className="cl-evidence-text">This is the first assessment of this issue. Later assessments list what changed.</p>
        )}

        {reassessment && (
          <>
            <p className="cl-evidence-text">{changes}</p>

            <EvidenceField
              label="Previous assessment"
              value={reassessment.previousAssessedAt}
            />

            {reassessment.cleared.length > 0 && (
              <EvidenceField label="Cleared" value={reassessment.cleared.map(item => item.title)} />
            )}

            {reassessment.added.length > 0 && (
              <EvidenceField label="New" value={reassessment.added.map(item => item.title)} />
            )}

            {reassessment.changed.length > 0 && (
              <EvidenceField
                label="Changed status"
                value={reassessment.changed.map(item => `${item.title} (${GATE_LABELS[item.from] || item.from} → ${GATE_LABELS[item.to] || item.to})`)}
              />
            )}
          </>
        )}

      </EvidenceCard>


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
