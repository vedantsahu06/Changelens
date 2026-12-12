/**
 * Presentation helpers for M5 — Release Confidence results.
 *
 * The verdict, gates and score come from the backend module. These
 * helpers only translate the shared module-result format into plain words
 * and UI structures. Pure functions (no React), so they can be
 * unit-tested with Node.
 */


export const VERDICT_TONE = {
  blocked: 'danger',
  conditional: 'warning',
  unknown: 'warning',
  ready: 'success',
  invalid: 'danger'
};


export const GATE_LABELS = {
  blocker: 'Blocks release',
  warning: 'Clear before release',
  unknown: 'Not verified',
  advisory: 'Advisory',
  passed: 'Passed'
};


export const GATE_TONE = {
  blocker: 'danger',
  warning: 'warning',
  unknown: 'warning',
  advisory: 'neutral',
  passed: 'success'
};


export const PROGRESS_LABELS = {
  open: 'Not started',
  'in-progress': 'Work under way',
  addressed: 'Covered by completed work',
  unverified: 'Could not be verified',
  passed: 'Passed'
};


export const SEVERITY_LABELS = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Low',
  unknown: 'Unknown'
};


export const SOURCE_LABELS = {
  M1: 'Blast radius',
  M2: 'Incident history',
  M3: 'Change governance',
  M5: 'Release confidence'
};


export const SCORE_MEANING =
  'Weighted completion of the release conditions out of 100. It ranks how much known work is done; it is not a probability that the release will succeed. Blockers decide the verdict regardless of the score.';


const GATE_ORDER = ['blocker', 'warning', 'unknown', 'advisory', 'passed'];


function resultOf(releaseConfidence) {

  return releaseConfidence?.status === 'ready' ? releaseConfidence.result : null;

}


function plural(count, singular, pluralForm = `${singular}s`) {

  return `${count} ${count === 1 ? singular : pluralForm}`;

}


/**
 * Sentence relating the release blockers to the plan's must-do actions,
 * so the Overview never shows two numbers that seem to disagree.
 */
export function describeBlockers(summary) {

  const blockers = summary?.blockers ?? 0;

  const mustDo = summary?.mustDoBeforeRelease ?? 0;

  if (blockers === 0) return null;

  return mustDo > 0
    ? `${plural(blockers, 'risk')} ${blockers === 1 ? 'blocks' : 'block'} release until the ${mustDo === 1 ? 'action' : `${mustDo} actions`} the mitigation plan marks "Must do before release" ${mustDo === 1 ? 'is' : 'are'} done.`
    : `${plural(blockers, 'risk')} ${blockers === 1 ? 'blocks' : 'block'} release.`;

}


/**
 * Summary of the changes since the previous assessment, or null.
 */
export function describeReassessment(reassessment) {

  if (!reassessment) return null;

  if (reassessment.unchanged) return 'No change since the previous assessment.';

  const parts = [];

  if (typeof reassessment.scoreChange === 'number' && reassessment.scoreChange !== 0) {
    parts.push(`score ${reassessment.scoreChange > 0 ? '+' : ''}${reassessment.scoreChange}`);
  }

  if ((reassessment.cleared || []).length > 0) {
    parts.push(`${plural(reassessment.cleared.length, 'condition')} cleared`);
  }

  if ((reassessment.added || []).length > 0) {
    parts.push(`${plural(reassessment.added.length, 'new condition')}`);
  }

  if ((reassessment.changed || []).length > 0) {
    parts.push(`${plural(reassessment.changed.length, 'condition')} changed status`);
  }

  if (parts.length === 0) return null;

  return `Since the previous assessment: ${parts.join(', ')}.`;

}


/**
 * Model for the Overview "Release confidence" card.
 */
export function selectReleaseOverview(releaseConfidence, limit = 3) {

  const status = releaseConfidence?.status || 'idle';

  const result = resultOf(releaseConfidence);

  if (!result) {

    return {
      status,
      message: status === 'loading' || status === 'idle'
        ? 'Assessing release readiness…'
        : releaseConfidence?.error || 'Release readiness is unavailable.',
      conditions: []
    };

  }

  const summary = result.summary || {};

  const data = result.data || {};

  const conditions = (data.conditions || []).filter(condition => condition.gate !== 'passed');

  const ordered = [...conditions].sort((left, right) =>
    GATE_ORDER.indexOf(left.gate) - GATE_ORDER.indexOf(right.gate)
  );

  return {
    status: 'ready',
    partial: result.status !== 'completed',
    verdict: summary.verdict,
    verdictLabel: summary.verdictLabel,
    tone: VERDICT_TONE[summary.verdict] || 'neutral',
    headline: summary.headline || null,
    score: summary.readinessScore ?? null,
    scoreMeaning: SCORE_MEANING,
    blockerSentence: describeBlockers(summary),
    counts: {
      blockers: summary.blockers ?? 0,
      warnings: summary.warnings ?? 0,
      unverified: summary.unverified ?? 0,
      advisories: summary.advisories ?? 0,
      passed: summary.passed ?? 0
    },
    dimensions: (data.dimensions || []).map(dimension => ({
      id: dimension.id,
      label: dimension.label,
      weight: dimension.weight,
      completion: dimension.completion,
      open: dimension.blockers + dimension.warnings + dimension.unknown + dimension.advisories,
      // No conditions at all: nothing was found to do in this area (for
      // example a low blast radius), which is not the same as finished
      // work. The card says so instead of showing a bare "100%".
      empty: dimension.conditions === 0,
      valueLabel: dimension.conditions === 0 ? 'Nothing found' : `${dimension.completion}%`,
      hint: dimension.conditions === 0
        ? `No risks were found in this area, so it counts as complete (${dimension.weight} points).`
        : `${dimension.completion}% of the work in this area is done (${dimension.contribution} of ${dimension.weight} points).`,
      tone: dimension.conditions === 0
        ? 'neutral'
        : dimension.blockers > 0
        ? 'danger'
        : dimension.warnings + dimension.unknown > 0
          ? 'warning'
          : 'success'
    })),
    conditions: ordered.slice(0, limit).map(condition => ({
      id: condition.id,
      title: condition.title,
      gate: condition.gate,
      gateLabel: GATE_LABELS[condition.gate] || condition.gate,
      tone: GATE_TONE[condition.gate] || 'neutral',
      clearedBy: condition.clearedBy,
      evidence: [`M5:evidence:condition:${String(condition.id).replace(/^M5:condition:/, '')}`]
    })),
    remaining: Math.max(ordered.length - limit, 0),
    reassessment: describeReassessment(data.reassessment),
    governanceAssessed: summary.governanceAssessed !== false
  };

}


/**
 * Conditions grouped by gate, most serious first, for the Evidence view.
 */
export function selectConditionGroups(result) {

  const conditions = result?.data?.conditions || [];

  return GATE_ORDER
    .map(gate => ({
      gate,
      title: GATE_LABELS[gate],
      tone: GATE_TONE[gate],
      conditions: conditions.filter(condition => condition.gate === gate)
    }))
    .filter(group => group.conditions.length > 0);

}


/**
 * Release Readiness graph overlay, or null when there is nothing to show.
 */
export function selectReleaseOverlay(result) {

  const overlay = result?.graphOverlay;

  if (!overlay || !Array.isArray(overlay.highlightedNodeIds) || overlay.highlightedNodeIds.length === 0) {
    return null;
  }

  return {
    highlightedNodeIds: overlay.highlightedNodeIds,
    highlightedEdgeIds: overlay.highlightedEdgeIds || [],
    annotations: (overlay.annotations || []).map(annotation => ({
      ...annotation,
      nodeId: annotation.nodeId || annotation.targetId
    }))
  };

}


/**
 * Open conditions that the Release Readiness graph cannot show, because
 * none of their entities is in the context graph (for example governance
 * that could not be checked, or a risk M4 tied to no entity). The view
 * lists them below the graph so no open condition is invisible there.
 */
export function selectUnmappedConditions(result, graph) {

  const nodeIds = new Set((graph?.nodes || []).map(node => node.id));

  return (result?.data?.conditions || [])
    .filter(condition => condition.gate !== 'passed')
    .filter(condition => !(condition.entityIds || []).some(id => nodeIds.has(id) && id !== result?.data?.change?.nodeId))
    .sort((left, right) => GATE_ORDER.indexOf(left.gate) - GATE_ORDER.indexOf(right.gate))
    .map(condition => ({
      id: condition.id,
      title: condition.title,
      gateLabel: GATE_LABELS[condition.gate] || condition.gate
    }));

}


/**
 * Short subtitle for the Evidence category.
 */
export function describeReleaseConfidence(releaseConfidence) {

  const status = releaseConfidence?.status;

  if (status === 'loading' || status === 'idle') return 'Assessing release readiness…';

  const result = resultOf(releaseConfidence);

  if (!result) return 'Unavailable';

  const summary = result.summary || {};

  const parts = [summary.verdictLabel || 'Assessed'];

  if (typeof summary.readinessScore === 'number') {
    parts.push(`Readiness ${summary.readinessScore}/100`);
  }

  if (summary.blockers) {
    parts.push(plural(summary.blockers, 'blocker'));
  }

  return parts.join(' · ');

}
