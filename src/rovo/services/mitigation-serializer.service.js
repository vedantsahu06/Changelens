/**
 * Serialises S1 — Mitigation Management state for the Rovo agent.
 *
 * Rovo gets the plan in plain words: numbered actions (the numbers the
 * user can use to ask Rovo to create Jira work for specific actions), who
 * owns them, when they are due, their Jira issue and status, what changed
 * since approval, and risks accepted without mitigation. Internal IDs,
 * scores and status codes are translated or left out.
 */

const LIMITS = { items: 25, text: 300, risks: 10 };

const STATUS_WORDING = {
  'not-tracked': 'Planned, not yet tracked in Jira',
  todo: 'Tracked in Jira, not started',
  'in-progress': 'In progress in Jira',
  done: 'Done in Jira (outcome still to be verified)',
  unavailable: 'Its Jira issue cannot be read (deleted or no access); not counted as done',
  dropped: 'Dropped by the team'
};

const PRIORITY_WORDING = {
  P1: 'Must do before release',
  P2: 'Should do before release',
  P3: 'Follow-up'
};

const STAGE_WORDING = {
  approved: 'Approved; no Jira work created yet',
  'in-progress': 'In progress',
  'awaiting-verification': 'All planned work is done; outcomes still to be verified before release',
  verified: 'All planned work is done and verified'
};


function clip(value, max = LIMITS.text) {

  if (!value) return null;

  const text = String(value);

  return text.length > max ? `${text.slice(0, max - 1)}…` : text;

}


function priorityWording(item) {

  if (item.phase === 'during-release') return item.priority === 'P1' ? 'Must do during rollout' : 'Do during rollout';

  return PRIORITY_WORDING[item.priority] || 'Follow-up';

}


export function serializeMitigationForRovo({ mitigation, remediation, access }) {

  const approved = mitigation && ['completed', 'partial'].includes(mitigation.status);

  if (!approved) {

    const plan = remediation?.data?.mitigationPlan;

    const open = (remediation?.data?.actions || []).filter(action => action.status !== 'done');

    return {
      approved: false,
      message: open.length > 0
        ? 'No mitigation plan has been approved for this change yet. An engineer reviews, edits and approves the proposed plan in the ChangeLens panel on the issue (Overview > Mitigation plan). Only then can Jira work be created.'
        : 'There are no open mitigation actions to approve for this change.',
      proposedActions: open.slice(0, 10).map((action, index) => ({
        number: index + 1,
        action: clip(action.title, 200),
        priority: priorityWording({ priority: action.priority?.level, phase: action.phase }),
        doneWhen: clip(action.completionCriteria),
        suggestedOwner: action.owner?.displayName || null
      })),
      proposedPlanActions: plan?.totals?.open ?? open.length,
      youCanApprove: Boolean(access?.canApprove)
    };

  }

  const summary = mitigation.summary || {};

  const counts = summary.counts || {};

  const data = mitigation.data || {};

  return {
    approved: true,
    stage: STAGE_WORDING[summary.stage] || summary.stage,
    headline: clip(summary.headline, 400),
    approvedAt: summary.approvedAt || null,
    progress: `${counts.progressDone ?? 0} of ${counts.progressTotal ?? 0} planned actions done`,
    mustDoBeforeReleaseStillOpen: counts.mustDoOpen ?? 0,
    overdue: counts.overdue ?? 0,
    notTrackedInJira: counts.notTracked ?? 0,
    withoutOwner: counts.unowned ?? 0,
    actions: (data.items || []).slice(0, LIMITS.items).map(item => ({
      number: item.order,
      action: clip(item.title, 200),
      priority: priorityWording(item),
      status: item.status === 'done' && item.verification?.label
        ? `Done in Jira; verification: ${item.verification.label.toLowerCase()}`
        : STATUS_WORDING[item.status] || item.status,
      jiraIssue: item.work?.issueKey || null,
      jiraStatus: item.work?.jiraStatus || null,
      owner: item.owner?.displayName || null,
      due: item.dueDate || null,
      overdue: item.overdue || undefined,
      doneWhen: clip(item.completionCriteria),
      droppedBecause: item.dropReason ? clip(item.dropReason) : undefined,
      noLongerNeeded: item.stillProposed === false ? true : undefined
    })),
    acceptedRisks: (data.riskCoverage || [])
      .filter(risk => risk.coverage === 'accepted')
      .slice(0, LIMITS.risks)
      .map(risk => clip(risk.title, 200)),
    newActionsSinceApproval: (data.drift?.newActions || []).slice(0, 10).map(action => clip(action.title, 200)),
    attention: (mitigation.findings || []).slice(0, 8).map(finding => clip(finding.title, 200)),
    youCanCreateJiraWork: Boolean(access?.canCreate),
    note: 'Done in Jira means the work is finished, not that the risk is verified. Releasing remains a human decision.'
  };

}
