/**
 * Serialises S3 — Knowledge Retention state for the Rovo agent.
 *
 * Plain words only: how many verified outcomes are retained for this
 * change, which verified outcomes still need a person's sign-off, their
 * retained lessons, and retained verified outcomes from earlier changes
 * that relate to this change. Internal IDs and evidence references are
 * left out, and proof is described only as the current user may see it.
 */

import {
  getMechanismLabel
} from '../../modules/incident-memory/index.js';


const LIMITS = { items: 20, shared: 12, text: 300 };


const STAGE_WORDING = {
  'nothing-to-retain': 'Nothing to retain yet',
  'waiting-for-verified-outcomes': 'Waiting for verified outcomes',
  'ready-to-retain': 'Verified outcomes are ready for sign-off',
  'partially-retained': 'Some verified outcomes are retained',
  retained: 'All verified outcomes are retained',
  'needs-review': 'Retained outcomes need review'
};


const RETENTION_WORDING = {
  retained: 'Retained after sign-off',
  'awaiting-retention': 'Verified; waiting for a person to review and retain it',
  withdrawn: 'Withdrawn from retained knowledge; the verification is still valid',
  outdated: 'A retained copy exists from an earlier verification; re-retain it after review'
};


function clip(value, max = LIMITS.text) {

  if (!value) return null;

  const text = String(value);

  return text.length > max ? `${text.slice(0, max - 1)}…` : text;

}


function proofWording(proof) {

  if (proof.hidden) return 'A proof you cannot open';

  if (proof.deleted) return `${proof.kindLabel || 'Proof'} removed since verification`;

  const name = clip(proof.title || proof.ref, 100);

  if (proof.kind === 'jira') return `Jira issue ${proof.ref}${proof.title && proof.title !== proof.ref ? ` (${proof.title})` : ''}`;

  if (proof.kind === 'attachment') return `File "${name}" on ${proof.issueKey || 'the work item'}`;

  if (proof.kind === 'confluence') return `Confluence page "${name}"`;

  if (proof.kind === 'link') return `Link ${clip(proof.ref, 160)} (not checked by ChangeLens)`;

  return name;

}


function proofKindsWording(kinds = []) {

  const labels = { attachment: 'attachment', jira: 'Jira issue', confluence: 'Confluence page', link: 'link' };

  return kinds.map(kind => labels[kind] || kind).join(', ');

}


export function serializeKnowledgeForRovo({ knowledge, mitigation }) {

  const active = knowledge && ['completed', 'partial'].includes(knowledge.status);

  if (!active) {

    return {
      active: false,
      message: mitigation && ['completed', 'partial'].includes(mitigation.status)
        ? 'Retained verified outcomes are not available right now. Try again in a moment.'
        : 'Knowledge retention starts after a mitigation plan is approved and its outcome is verified by a person in the ChangeLens panel.'
    };

  }

  const summary = knowledge.summary || {};

  const counts = summary.counts || {};

  const data = knowledge.data || {};

  return {
    active: true,
    stage: STAGE_WORDING[summary.stage] || summary.stageLabel || summary.stage,
    headline: clip(summary.headline, 400),
    progress: `${counts.retained ?? 0} of ${counts.verified ?? 0} verified outcomes retained for future changes`,
    awaitingSignOff: counts.awaitingRetention ?? 0,
    needsReview: counts.needsReview ?? 0,
    sharedOutcomesAvailable: counts.sharedOutcomes ?? 0,
    relevantSharedOutcomes: counts.relevantSharedOutcomes ?? 0,
    verifiedOutcomes: (data.items || []).slice(0, LIMITS.items).map(item => ({
      action: clip(item.title, 200),
      mustDoBeforeRelease: item.mustDo || undefined,
      verifiedBy: item.verification?.by?.displayName || 'a team member',
      verifiedAt: item.verification?.at || null,
      selfVerified: item.verification?.selfVerified || undefined,
      doneWhen: clip(item.completionCriteria),
      proof: (item.verification?.proofs || []).slice(0, 4).map(proofWording),
      retention: RETENTION_WORDING[item.retentionState] || item.retentionState,
      retainedBy: item.retained?.retainedBy?.displayName || undefined,
      retainedAt: item.retained?.retainedAt || undefined,
      lesson: clip(item.retained?.lesson) || undefined,
      withdrawnBecause: item.withdrawn?.reason ? clip(item.withdrawn.reason) : undefined
    })),
    retainedOutcomesNeedingReview: (data.needsReview || []).slice(0, 8).map(entry => ({
      action: clip(entry.title, 200),
      why: clip(entry.reason, 300),
      lesson: clip(entry.lesson) || undefined,
      retainedAt: entry.retainedAt || null
    })),
    retainedOutcomesFromEarlierChanges: (data.outcomes || []).slice(0, LIMITS.shared).map(outcome => ({
      sourceChange: outcome.sourceIssueKey,
      action: clip(outcome.actionTitle, 200),
      relatesBecause: (outcome.relevance?.sharedMechanisms || []).length > 0
        ? `Shared failure mechanisms: ${outcome.relevance.sharedMechanisms.map(getMechanismLabel).join(', ')}`
        : 'Similar wording to this change',
      lesson: clip(outcome.lesson) || undefined,
      doneWhen: clip(outcome.completionCriteria),
      verifiedBy: outcome.verification?.by?.displayName || 'a team member',
      verifiedAt: outcome.verification?.at || null,
      proof: outcome.verification?.proofCount
        ? `${outcome.verification.proofCount} proof item(s): ${proofKindsWording(outcome.verification.proofKinds)}`
        : undefined,
      retainedBy: outcome.retainedBy?.displayName || undefined,
      retainedAt: outcome.retainedAt || null
    })),
    attention: (knowledge.findings || []).slice(0, 8).map(finding => clip(finding.title, 200)),
    howToRetain: 'A person reviews each verified outcome in the ChangeLens panel (Overview > Knowledge retention), adds an optional post-release lesson and signs it off. Rovo cannot retain or withdraw outcomes.',
    note: 'Only outcomes verified with proof by S2 and signed off by a person are retained. Retained outcomes from earlier changes are evidence to consider, not proof they apply to this change; confirm before reusing.'
  };

}
