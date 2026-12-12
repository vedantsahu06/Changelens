/**
 * Serialises an M5 — Release Confidence result for the Rovo agent.
 *
 * Rovo only needs the verdict, the reasons and what to do next, in plain
 * words. Internal values (gate and progress codes, dimension IDs,
 * condition and action IDs) are translated or left out, because Rovo
 * tends to quote raw values, which read as jargon to users.
 */

const LIMITS = {
  conditions: 12,
  passed: 8,
  steps: 5,
  changes: 6,
  text: 360
};


const VERDICT_WORDING = {
  blocked: 'Blocked: at least one condition must be cleared before release',
  conditional: 'Conditional: no blockers, but open conditions should be cleared before release',
  unknown: 'Not enough evidence: nothing known blocks release, but some areas could not be verified',
  ready: 'Ready for human approval: every known condition is cleared',
  invalid: 'Cannot assess: the engineering context failed validation'
};


const PROGRESS_WORDING = {
  open: 'Not started',
  'in-progress': 'Work under way',
  addressed: 'Covered by completed work (confirm before approving)',
  unverified: 'Could not be verified',
  passed: 'Passed'
};


const SEVERITY_WORDING = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Low',
  unknown: 'Unknown (some sources could not be checked)'
};


const SOURCE_WORDING = {
  M1: 'Blast radius',
  M2: 'Incident history',
  M3: 'Change governance',
  M5: 'Release confidence'
};


function clip(value) {

  if (typeof value !== 'string') return value ?? null;

  return value.length > LIMITS.text ? `${value.slice(0, LIMITS.text - 1)}…` : value;

}


function serializeCondition(condition) {

  return {
    condition: clip(condition.title),
    area: clip(condition.dimensionLabel || null),
    identifiedBy: SOURCE_WORDING[condition.source] || null,
    severity: SEVERITY_WORDING[condition.severity] || null,
    progress: PROGRESS_WORDING[condition.progress] || null,
    why: clip(condition.reason),
    clearedWhen: clip(condition.clearedBy),
    actions: (condition.actions || [])
      .filter(action => action.status !== 'done')
      .slice(0, 3)
      .map(action => clip(action.title))
  };

}


export function serializeReleaseConfidenceForRovo(result) {

  const data = result?.data || {};

  const summary = result?.summary || {};

  const dimensions = data.dimensions || [];

  const labels = new Map(dimensions.map(dimension => [dimension.id, dimension.label]));

  const conditions = (data.conditions || []).map(condition => ({
    ...condition,
    dimensionLabel: labels.get(condition.dimension) || null
  }));

  const byGate = gate => conditions.filter(condition => condition.gate === gate);

  const reassessment = data.reassessment;


  return {

    module: 'M5',

    name: 'Release Confidence',

    analysisCompleteness: result?.status === 'completed'
      ? 'Complete'
      : 'Partial (some inputs were missing; see limitations)',

    verdict: VERDICT_WORDING[summary.verdict] || summary.verdictLabel || null,

    headline: summary.headline || null,

    readinessScore: {
      value: summary.readinessScore ?? null,
      outOf: 100,
      meaning: 'Weighted completion of the release conditions. It ranks how much known work is done; it is not a probability that the release will succeed. Blockers decide the verdict regardless of the score.'
    },

    counts: {
      blockers: summary.blockers ?? 0,
      shouldClearBeforeRelease: summary.warnings ?? 0,
      notVerified: summary.unverified ?? 0,
      advisories: summary.advisories ?? 0,
      checksPassed: summary.passed ?? 0,
      risksInTheMitigationPlan: summary.risks?.total ?? 0,
      risksStillOpen: summary.risks?.open ?? 0,
      mustDoActionsBeforeRelease: summary.mustDoBeforeRelease ?? 0
    },

    areas: dimensions.map(dimension => ({
      area: dimension.label,
      weightPercent: dimension.weight,
      completionPercent: dimension.completion,
      blockers: dimension.blockers,
      openConditions: dimension.blockers + dimension.warnings + dimension.unknown + dimension.advisories
    })),

    blockers: byGate('blocker').slice(0, LIMITS.conditions).map(serializeCondition),

    shouldClearBeforeRelease: byGate('warning').slice(0, LIMITS.conditions).map(serializeCondition),

    notVerified: byGate('unknown').slice(0, LIMITS.conditions).map(serializeCondition),

    advisories: byGate('advisory').slice(0, LIMITS.conditions).map(serializeCondition),

    passedChecks: byGate('passed').slice(0, LIMITS.passed).map(condition => clip(condition.title)),

    nextSteps: (data.nextSteps || []).slice(0, LIMITS.steps).map(step => ({
      step: clip(step.title),
      doneWhen: clip(step.completionCriteria),
      status: step.status === 'in-progress' ? 'Work under way' : 'Not started',
      suggestedOwner: step.owner || null,
      clearsConditions: (step.clears || []).length
    })),

    changesSinceLastAssessment: reassessment
      ? {
          previousVerdict: VERDICT_WORDING[reassessment.previousVerdict] || null,
          previousScore: reassessment.previousScore,
          scoreChange: reassessment.scoreChange,
          cleared: (reassessment.cleared || []).slice(0, LIMITS.changes).map(item => clip(item.title)),
          newConditions: (reassessment.added || []).slice(0, LIMITS.changes).map(item => clip(item.title)),
          nothingChanged: Boolean(reassessment.unchanged)
        }
      : 'This is the first assessment for this issue.',

    targetReleases: (data.targetReleases || []).map(release => release.name),

    releaseDecision: 'Not made. ChangeLens assesses readiness only; an authorised engineer approves or rejects the release.',

    limitations: (result?.limitations || [])
      .map(item => (typeof item === 'string' ? item : item?.message))
      .filter(Boolean)
      .map(clip),

    interpretationGuidance: [
      'Lead with the verdict and the blockers, then what clears them.',
      'The readiness score ranks completion of known work; never call it a probability, a chance or a confidence percentage of success.',
      'Never say the change is safe or approved for release. The best possible verdict is ready for human approval.',
      'Not verified means the evidence could not be checked; it is not a pass.',
      'Covered by completed work still needs confirmation before approval.',
      'The next steps are the mitigation plan actions; do not invent others.'
    ]

  };

}
