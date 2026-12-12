/**
 * Mitigation plan draft for M4 — Remediation Intelligence.
 *
 * The architecture's workflow is:
 *
 *   ... -> M4 Remediation Intelligence -> M5 Release Confidence
 *       -> Human approval of the mitigation plan -> S1 Mitigation
 *          Management -> S2 Verification -> ...
 *
 * M4 therefore produces a DRAFT plan. It is never approved by M4, never
 * creates Jira work and never changes anything: an engineer reviews and
 * approves it, and only then does S1 track it (S1's prerequisite is
 * APPROVED_MITIGATION_PLAN). The plan identifier is a content hash, so the
 * same analysis always yields the same plan ID and an approval can be tied
 * to exactly what was reviewed.
 */

import { createHash } from 'node:crypto';

import {
  ACTION_PHASE,
  PLAN_PHASES
} from '../config/remediation.config.js';


function phaseOf(action) {

  // Follow-up priority work moves after the release, except rollout
  // actions, which only make sense during it.
  if (action.priority?.level === 'P3' && ACTION_PHASE[action.type] !== 'during-release') {
    return 'after-release';
  }

  return ACTION_PHASE[action.type] || 'before-release';

}


export function buildMitigationPlan({ actions, snapshotId, change, recommendedStrategyId }) {

  const open = actions.filter(action => action.status !== 'done');

  const steps = actions.map((action, index) => ({
    order: index + 1,
    actionId: action.id,
    title: action.title,
    type: action.type,
    phase: phaseOf(action),
    priority: action.priority.level,
    releaseBlocking: action.priority.releaseBlocking,
    owner: action.owner || null,
    completionCriteria: action.completionCriteria,
    expectedEvidence: action.expectedEvidence || null,
    status: action.status,
    trackedBy: action.trackedBy || []
  }));

  const phases = PLAN_PHASES.map(phase => ({
    ...phase,
    actionIds: steps
      .filter(step => step.phase === phase.id && step.status !== 'done')
      .map(step => step.actionId)
  }));

  const digest = createHash('sha256')
    .update(JSON.stringify({
      snapshotId,
      issueKey: change.key,
      steps: steps.map(step => [step.actionId, step.priority, step.status])
    }))
    .digest('hex')
    .slice(0, 16);

  const unowned = open.filter(action => !action.owner).length;

  return {
    id: `M4:plan:${digest}`,
    issueKey: change.key,
    status: 'draft',
    requiresHumanApproval: true,
    approvalNote:
      'This is a proposed plan. An engineer must review, adjust and approve it before any work is created or tracked. M4 does not approve plans or change Jira.',
    recommendedStrategyId,
    phases,
    steps,
    totals: {
      actions: actions.length,
      open: open.length,
      releaseBlocking: open.filter(action => action.priority.releaseBlocking).length,
      inProgress: actions.filter(action => action.status === 'in-progress').length,
      coveredByCompletedWork: actions.filter(action => action.status === 'done').length,
      withoutSuggestedOwner: unowned
    },
    nextStep: open.length > 0
      ? 'Review the plan, confirm owners and approve it so the actions can be tracked to completion.'
      : 'No open mitigation actions remain. Verify the completed work before release.'
  };

}
