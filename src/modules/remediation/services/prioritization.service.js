/**
 * Prioritisation for M4 — Remediation Intelligence.
 *
 * Orders mitigation actions so the work that removes the most serious
 * risk comes first. The score is explainable: every component is listed
 * in the action's priority.reasons.
 *
 *   score = weight of the worst risk the action mitigates
 *         + bonus per additional risk it mitigates        (capped)
 *         + bonus for an unresolved direct blocker
 *         + bonus when history names a mechanism the change ignores
 *         + bonus per supporting historical record        (capped)
 *         + effort adjustment (cheap actions first)
 *
 * Levels: P1 (before release, blocking), P2 (before release,
 * recommended), P3 (follow-up). Actions already completed by connected
 * work are marked "done" and kept for traceability.
 */

import {
  SEVERITY_WEIGHT,
  SEVERITY_ORDER,
  PRIORITY_LEVELS,
  PRIORITY_ADJUSTMENTS,
  ACTION_PHASE
} from '../config/remediation.config.js';


export function worstSeverity(severities) {

  const known = severities.filter(severity => SEVERITY_ORDER.includes(severity));

  if (known.length === 0) return null;

  return known.sort((left, right) =>
    SEVERITY_ORDER.indexOf(left) - SEVERITY_ORDER.indexOf(right)
  )[0];

}


function levelFor(score, forcedBlocking) {

  if (forcedBlocking || score >= PRIORITY_LEVELS.P1.minScore) return 'P1';

  if (score >= PRIORITY_LEVELS.P2.minScore) return 'P2';

  return 'P3';

}


/**
 * When in the release an action belongs. Rollout and monitoring work only
 * makes sense during the release; follow-up (P3) work moves after it.
 */
export function actionPhase(type, level) {

  if (ACTION_PHASE[type] === 'during-release') return 'during-release';

  if (level === 'P3') return 'after-release';

  return 'before-release';

}


/**
 * Adds priority information to every action and returns them sorted.
 */
export function prioritizeActions(actions, risks) {

  const riskById = new Map(risks.map(risk => [risk.id, risk]));

  const adjust = PRIORITY_ADJUSTMENTS;

  const prioritized = actions.map(action => {

    const mitigated = action.mitigates
      .map(id => riskById.get(id))
      .filter(Boolean);

    const severities = mitigated.map(risk => risk.severity);

    const worst = worstSeverity(severities) || 'low';

    const reasons = [];

    let score = SEVERITY_WEIGHT[worst] ?? SEVERITY_WEIGHT.low;

    reasons.push(`Mitigates a ${worst === 'unknown' ? 'risk with unknown severity' : `${worst}-severity risk`}`);

    const containment = action.basis === 'containment';

    if (containment) {
      score -= adjust.containmentPenalty;
      reasons.push('Limits impact but does not remove the cause');
    }

    const additional = containment
      ? 0
      : Math.min(
          Math.max(mitigated.length - 1, 0),
          adjust.maxAdditionalRisks
        );

    if (additional > 0) {
      score += additional * adjust.perAdditionalRisk;
      reasons.push(`Also mitigates ${mitigated.length - 1} more risk(s)`);
    }

    if (action.directBlocker) {
      score += adjust.directBlocker;
      reasons.push('Removes an unresolved direct blocker');
    }

    if (action.type === 'fix-reuse' || action.type === 'safeguard') {
      score += adjust.removesCause;
      reasons.push('Removes the cause rather than detecting it');
    }

    if (action.hiddenRisk) {
      score += adjust.hiddenRisk;
      reasons.push('History names this failure mode although the change does not');
    }

    const historical = Math.min(
      (action.historicalBasis || []).length,
      adjust.maxHistoricalRecords
    );

    if (historical > 0) {
      score += historical * adjust.perHistoricalRecord;
      reasons.push(`Backed by ${action.historicalBasis.length} historical record(s)`);
    }

    score += adjust.effort[action.effort] ?? 0;

    score = Math.max(0, Math.round(score));


    // Release-blocking regardless of score: unresolved direct blockers and
    // anything that mitigates a critical risk.

    const forcedBlocking =
      Boolean(action.directBlocker && action.type === 'dependency') ||
      worst === 'critical';

    const done = action.status === 'done';

    const level = done ? 'done' : levelFor(score, forcedBlocking);

    const phase = actionPhase(action.type, level);

    return {
      ...action,
      riskSeverity: worst,
      phase,
      priority: {
        score: done ? 0 : score,
        level,
        label: done
          ? 'Covered by completed work'
          : phase === 'during-release'
            ? (level === 'P1' ? 'During rollout (required)' : 'During rollout')
            : PRIORITY_LEVELS[level].label,
        releaseBlocking: level === 'P1',
        reasons
      }
    };

  });


  const levelOrder = { P1: 0, P2: 1, P3: 2, done: 3 };

  // Ranks follow the order the work happens: done work last, then by
  // release phase, then by priority, so the numbered plan reads in order.
  const phaseOrder = { 'before-release': 0, 'during-release': 1, 'after-release': 2 };

  const stage = action => action.priority.level === 'done' ? 3 : phaseOrder[action.phase] ?? 0;

  return prioritized.sort((left, right) =>
    stage(left) - stage(right) ||
    levelOrder[left.priority.level] - levelOrder[right.priority.level] ||
    right.priority.score - left.priority.score ||
    left.title.localeCompare(right.title)
  ).map((action, index) => ({
    ...action,
    rank: index + 1
  }));

}


/**
 * Coverage of each risk by its actions.
 *
 *   addressed    an action is already covered by completed connected work
 *                (still to be verified; completion is not verification)
 *   in-progress  connected work is planned or under way
 *   unaddressed  only proposed actions exist
 */
export function assessRiskCoverage(risks, actions) {

  return risks.map(risk => {

    const related = actions.filter(action => action.mitigates.includes(risk.id));

    const status = related.some(action => action.status === 'done')
      ? 'addressed'
      : related.some(action => action.status === 'in-progress')
        ? 'in-progress'
        : 'unaddressed';

    return {
      ...risk,
      status,
      actionIds: related.map(action => action.id)
    };

  });

}
