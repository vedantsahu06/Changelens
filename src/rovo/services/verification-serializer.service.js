/**
 * Serialises S2 — Verification Engine state for the Rovo agent.
 *
 * Plain words only: for every planned action whether it is verified, what
 * is still outstanding, why a verification failed or must be repeated,
 * and the proof behind it (only proof the asking user can open). Internal
 * IDs and status codes are translated or left out.
 */

const LIMITS = { items: 25, text: 300, proofs: 5 };

const STATE_WORDING = {
  'not-ready': 'The Jira work is not finished yet',
  ready: 'Finished; waiting for someone to verify the outcome',
  verified: 'Verified with proof',
  failed: 'Verification failed; the plan needs to be reassessed',
  'closed-without-fix': 'The Jira work was closed without a fix; the plan needs to be reassessed',
  stale: 'Was verified, but something changed since; needs verifying again',
  unavailable: 'Its Jira work cannot be read (deleted or no access); not counted as verified'
};

const STAGE_WORDING = {
  'nothing-to-verify': 'Nothing to verify',
  'waiting-for-work': 'Waiting for the planned work to finish',
  verifying: 'Verification in progress',
  'needs-reassessment': 'Some actions failed verification; the plan needs reassessment',
  verified: 'Every planned action is verified'
};

const RISK_WORDING = {
  verified: 'verified',
  'awaiting-verification': 'awaiting verification',
  'in-progress': 'work not finished',
  reassess: 'verification failed',
  accepted: 'accepted without mitigation',
  'covered-elsewhere': 'covered by other work (not verified by ChangeLens)',
  unresolved: 'unresolved'
};


function clip(value, max = LIMITS.text) {

  if (!value) return null;

  const text = String(value);

  return text.length > max ? `${text.slice(0, max - 1)}…` : text;

}


function proofWording(proof) {

  if (proof.hidden) return 'A proof you cannot open';

  if (proof.deleted) return `${proof.kindLabel} removed since verification`;

  const name = clip(proof.title, 120) || proof.ref;

  if (proof.kind === 'jira') return `Jira issue ${proof.ref}${name && name !== proof.ref ? ` (${name})` : ''}`;

  if (proof.kind === 'attachment') return `File "${name}" on ${proof.issueKey}`;

  if (proof.kind === 'confluence') return `Confluence page "${name}"`;

  return `Link ${clip(proof.ref, 160)} (not checked by ChangeLens)`;

}


export function serializeVerificationForRovo({ verification, mitigation }) {

  const active = verification && ['completed', 'partial'].includes(verification.status);

  if (!active) {
    return {
      active: false,
      message: mitigation && ['completed', 'partial'].includes(mitigation.status)
        ? 'Verification is not available right now. Try again in a moment.'
        : 'Verification starts after a mitigation plan is approved in the ChangeLens panel and its work is tracked in Jira.'
    };
  }

  const summary = verification.summary || {};

  const counts = summary.counts || {};

  const data = verification.data || {};

  return {
    active: true,
    stage: STAGE_WORDING[summary.stage] || summary.stage,
    headline: clip(summary.headline, 400),
    progress: `${counts.verified ?? 0} of ${counts.total ?? 0} planned actions verified`,
    readyToVerify: (counts.ready ?? 0) + (counts.stale ?? 0),
    needReassessment: counts.needsReassessment ?? 0,
    mustDoNotVerified: counts.mustDoUnverified ?? 0,
    actions: (data.items || []).slice(0, LIMITS.items).map(item => ({
      number: item.order,
      action: clip(item.title, 200),
      mustDoBeforeRelease: item.mustDo || undefined,
      verification: STATE_WORDING[item.state] || item.stateLabel,
      why: clip(item.reasons?.join(' '), 400),
      doneWhen: clip(item.completionCriteria),
      jiraIssue: item.work?.issueKey || null,
      verifiedBy: item.current?.outcome === 'verified' ? item.current.by?.displayName || 'a team member' : undefined,
      verifiedAt: item.current?.outcome === 'verified' ? item.current.at : undefined,
      failedBecause: item.current?.outcome === 'failed' ? clip(item.current.failureReason) : undefined,
      selfVerified: item.current?.selfVerified || undefined,
      proof: item.current?.proofs?.length
        ? item.current.proofs.slice(0, LIMITS.proofs).map(proofWording)
        : undefined
    })),
    risks: (data.risks || []).slice(0, 12).map(risk => `${clip(risk.title, 160)}: ${RISK_WORDING[risk.status] || risk.statusLabel}`),
    acceptedWithoutMitigation: (data.accepted || []).slice(0, 8).map(item => `${clip(item.title, 160)}${item.dropReason ? ` (reason: ${clip(item.dropReason, 160)})` : ''}`),
    attention: (verification.findings || []).slice(0, 8).map(finding => clip(finding.title, 200)),
    howToVerify: 'Verification is recorded by a person in the ChangeLens panel (Overview > Verification), with proof such as a test report attached to the work item, a test run issue, a Confluence page or a CI link. ChangeLens cannot verify on its own.',
    note: 'Only verified work counts as mitigating its risk; finished but unverified must-do work keeps the release blocked. Releasing remains a human decision.'
  };

}
