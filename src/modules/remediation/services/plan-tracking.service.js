/**
 * Approved-plan tracking for M4 — Remediation Intelligence.
 *
 * Once an engineer approves the mitigation plan, S1 (Mitigation
 * Management) tracks each approved action as Jira work. The request
 * handlers read that state (the S1 plan record plus the live status of
 * its Jira issues, as the current user can see them) and pass a compact
 * `tracking` summary to the analysis:
 *
 *   {
 *     trackedKeys: ['PAY-12', ...],
 *     actions: {
 *       [actionId]: { decision, issueKey, workStatus }
 *     }
 *   }
 *
 * workStatus is todo | in-progress | done | unavailable.
 *
 * M4 applies it here so its coverage reflects the tracked work exactly
 * like work from other connected Jira issues:
 *   - done work marks the action done and its risk addressed (still to be
 *     verified, as with any completed work);
 *   - work in progress marks the action in progress;
 *   - a created task that has not started changes nothing: creating a
 *     task alone does not reduce the risk;
 *   - a dropped action stays open: dropping records a decision, it does
 *     not resolve the risk;
 *   - Jira work the current user cannot see is ignored (never counted as
 *     done).
 *
 * The Jira issues S1 created are the mitigation, not a new risk, so they
 * are removed from the risk register (removeTrackedWorkRisks).
 */

const WORK_STATUS_LABELS = {
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done'
};


function trackingEntry(tracking, actionId) {

  const entry = tracking?.actions?.[actionId];

  return entry && typeof entry === 'object' ? entry : null;

}


export function applyPlanTracking(actions, tracking) {

  if (!tracking?.actions) return actions;

  return actions.map(action => {

    const entry = trackingEntry(tracking, action.id);

    if (!entry) return action;

    const plan = {
      decision: entry.decision === 'dropped' ? 'dropped' : 'planned',
      issueKey: entry.issueKey || null,
      workStatus: entry.issueKey ? entry.workStatus || 'unavailable' : null
    };

    const next = { ...action, plan };

    if (plan.decision !== 'planned' || !plan.issueKey || !WORK_STATUS_LABELS[plan.workStatus]) {
      return next;
    }

    const trackedBy = action.trackedBy || [];

    if (!trackedBy.some(item => item.key === plan.issueKey)) {
      next.trackedBy = [
        ...trackedBy,
        { key: plan.issueKey, summary: null, status: WORK_STATUS_LABELS[plan.workStatus], source: 'S1' }
      ];
    }

    if (plan.workStatus === 'done') {
      next.status = 'done';
    } else if (plan.workStatus === 'in-progress' && action.status !== 'done') {
      next.status = 'in-progress';
    }

    return next;

  });

}


export function removeTrackedWorkRisks(risks, tracking) {

  const keys = new Set(tracking?.trackedKeys || []);

  if (keys.size === 0) return risks;

  return risks.filter(risk => !(risk.issueKey && keys.has(risk.issueKey)));

}
