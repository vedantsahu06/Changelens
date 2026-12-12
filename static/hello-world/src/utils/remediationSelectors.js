/**
 * Presentation helpers for M4 — Remediation Intelligence results.
 *
 * Every recommendation, priority and strategy comes from the backend
 * module. These helpers only translate the shared module-result format
 * into plain words and UI structures. Pure functions (no React), so they
 * can be unit-tested with Node.
 */


export const PRIORITY_LABELS = {
  P1: 'Must do before release',
  P2: 'Should do before release',
  P3: 'Follow-up',
  done: 'Covered by completed work'
};


export const ROLLOUT_PRIORITY_LABELS = {
  P1: 'Must do during rollout',
  P2: 'Do during rollout',
  P3: 'Do during rollout'
};


/**
 * Plain priority wording for one action. Rollout and monitoring actions
 * happen during the release, so they are not labelled "before release".
 */
export function priorityLabelFor(action) {

  const level = action?.priority?.level;

  if (action?.phase === 'during-release' && ROLLOUT_PRIORITY_LABELS[level]) {
    return ROLLOUT_PRIORITY_LABELS[level];
  }

  return PRIORITY_LABELS[level] || action?.priority?.label;

}


export const PRIORITY_TONE = {
  P1: 'danger',
  P2: 'warning',
  P3: 'neutral',
  done: 'success'
};


export const STATUS_LABELS = {
  proposed: 'Not started',
  'in-progress': 'Work under way',
  done: 'Completed work found'
};


export const COVERAGE_LABELS = {
  unaddressed: 'Not yet addressed',
  'in-progress': 'Work under way',
  addressed: 'Covered by completed work'
};


export const RISK_LABELS = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Low',
  unknown: 'Unknown (sources missing)',
  'none-detected': 'None found'
};


export const SOURCE_LABELS = {
  M1: 'Blast radius',
  M2: 'Incident history',
  M3: 'Change governance'
};


export const BASIS_LABELS = {
  explicit: 'Explicit Jira link or recorded fact',
  history: 'Recorded history',
  inferred: 'Similarity (not linked in Jira)',
  potential: 'Possible impact (not confirmed)',
  playbook: 'General engineering practice',
  containment: 'Limits impact; does not remove the cause'
};


export const VERDICT_LABELS = {
  recommended: 'Recommended starting point',
  'usable-with-care': 'Usable with care',
  'insufficient-detail': 'Not enough recorded detail',
  'not-applicable': 'Does not cover this change',
  avoid: 'Did not hold'
};


export const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High'
};


const RESIDUAL_TONE = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  unknown: 'warning',
  low: 'neutral',
  'none-detected': 'success'
};


function resultOf(remediation) {

  return remediation?.status === 'ready' ? remediation.result : null;

}


/**
 * Model for the Overview "Recommended mitigations" card.
 */
export function selectRemediationOverview(remediation, limit = 4) {

  const status = remediation?.status || 'idle';

  const result = resultOf(remediation);

  if (!result) {

    return {
      status,
      message: status === 'loading' || status === 'idle'
        ? 'Planning mitigations…'
        : remediation?.error || 'Remediation planning is unavailable.',
      actions: []
    };

  }

  const summary = result.summary || {};

  const data = result.data || {};

  const open = (data.actions || []).filter(action => action.status !== 'done');

  const strategy = (data.strategies || []).find(
    item => item.id === data.recommendedStrategyId
  );

  return {
    status: 'ready',
    partial: result.status !== 'completed',
    headline: summary.headline || null,
    residualRisk: summary.residualRisk || 'unknown',
    residualRiskLabel: RISK_LABELS[summary.residualRisk] || summary.residualRisk || 'Unknown',
    tone: RESIDUAL_TONE[summary.residualRisk] || 'neutral',
    counts: {
      // Before-release must-dos only (a required rollout step is done
      // during the release), matching M4's headline and M5's blockers.
      mustDo: summary.mustDoBeforeRelease ?? summary.actionsByPriority?.P1 ?? 0,
      shouldDo: summary.actionsByPriority?.P2 ?? 0,
      followUp: summary.actionsByPriority?.P3 ?? 0,
      done: summary.actionsByPriority?.done ?? 0,
      open: summary.openActions ?? open.length,
      risks: summary.risksIdentified ?? 0
    },
    strategy: strategy
      ? {
          name: strategy.name,
          complement: (data.strategies || []).some(
            item => item.kind === 'complement' && item.available && item.id !== strategy.id
          )
        }
      : null,
    actions: open.slice(0, limit).map(action => ({
      id: action.id,
      title: action.title,
      why: action.description,
      level: action.priority?.level,
      priorityLabel: priorityLabelFor(action),
      tone: PRIORITY_TONE[action.priority?.level] || 'neutral',
      statusLabel: STATUS_LABELS[action.status] || action.status,
      owner: action.owner?.displayName || null,
      evidence: [
        `M4:evidence:rationale:${String(action.id).replace(/^M4:action:/, '')}`,
        ...(action.evidenceRefs || [])
      ]
    })),
    remaining: Math.max(open.length - limit, 0)
  };

}


/**
 * Actions grouped by plan phase, in plan order, for the Evidence view.
 */
export function selectPlanPhases(result) {

  const data = result?.data || {};

  const actionsById = new Map((data.actions || []).map(action => [action.id, action]));

  const phases = (data.mitigationPlan?.phases || [])
    .map(phase => ({
      id: phase.id,
      title: phase.title,
      description: phase.description,
      actions: phase.actionIds.map(id => actionsById.get(id)).filter(Boolean)
    }))
    .filter(phase => phase.actions.length > 0);

  const done = (data.actions || []).filter(action => action.status === 'done');

  if (done.length > 0) {
    phases.push({
      id: 'done',
      title: 'Covered by completed work',
      description: 'Connected work that is already done. Verify it before release.',
      actions: done
    });
  }

  return phases;

}


/**
 * Mitigation Map graph: the overlay entities with their annotations.
 * Returns null when there is nothing to show.
 */
export function selectMitigationOverlay(result) {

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
 * Short subtitle for the Evidence category.
 */
export function describeRemediation(remediation) {

  const status = remediation?.status;

  if (status === 'loading' || status === 'idle') return 'Planning mitigations…';

  const result = resultOf(remediation);

  if (!result) return 'Unavailable';

  const summary = result.summary || {};

  const parts = [];

  const open = summary.openActions ?? 0;

  parts.push(`${open} open action${open === 1 ? '' : 's'}`);

  const mustDo = summary.mustDoBeforeRelease ?? summary.actionsByPriority?.P1;

  if (mustDo) {
    parts.push(`${mustDo} before release`);
  }

  parts.push(`Remaining risk: ${(RISK_LABELS[summary.residualRisk] || summary.residualRisk || 'unknown').toLowerCase()}`);

  return parts.join(' · ');

}
