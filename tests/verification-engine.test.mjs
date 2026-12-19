/**
 * S2 — Verification Engine: verification rules (pure model), proof
 * normalisation and re-checks, the analyzer and how verification reaches
 * M4, S1 and M5.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveVerification,
  criteriaFingerprint,
  isNonFixResolution,
  recordAttempt,
  revokeAttempt,
  emptyRecord,
  currentAttempt
} from '../src/modules/verification/services/verification-model.service.js';
import { normalizeProofs, checkStoredProofs, normalizeLink } from '../src/modules/verification/services/proof.service.js';
import { parseConfluencePageId } from '../src/modules/verification/services/confluence-proof.client.js';
import { presentProof } from '../src/modules/verification/services/verification.service.js';
import { applyPlanTracking } from '../src/modules/remediation/services/plan-tracking.service.js';
import { runAnalysis } from '../src/orchestrator/analysis.orchestrator.js';
import { validateModuleResult } from '../src/shared/contracts/module-result.js';
import { getModuleDefinition, getOptionalModuleDependencies } from '../src/shared/contracts/module-registry.js';

import { fakeJira, fakeConfluence, workIssue, setup } from './helpers/s2-fixture.mjs';
import { persistedSnapshot } from './helpers/s1-fixture.mjs';


const ITEM = {
  actionId: 'M4:action:test:retry',
  title: 'Retry policy test',
  decision: 'planned',
  completionCriteria: 'The retry test passes.',
  expectedEvidence: 'Passing test.',
  work: { issueKey: 'PAY-700', issueId: '700' }
};

const LIVE = { visible: true, ...workIssue('PAY-700', '700') };

const ACTOR = { accountId: 'user-1', displayName: 'Riley' };


function verified(item = ITEM, live = LIVE, extra = {}) {

  return recordAttempt(emptyRecord('PAY-10', '2026-12-12T09:00:00.000Z'), {
    item,
    live,
    outcome: 'verified',
    proofs: [{ kind: 'attachment', ref: '9001', issueKey: 'PAY-700', title: 'retry-test-report.html' }],
    note: 'ok',
    actor: ACTOR,
    planId: 'plan-1',
    nowIso: '2026-12-12T09:00:00.000Z',
    ...extra
  }).record;

}


// ---------------------------------------------------------------------
// Verification rules
// ---------------------------------------------------------------------

test('Dropped actions are never verified; untracked and unfinished work is not ready', () => {
  assert.equal(deriveVerification({ item: { ...ITEM, decision: 'dropped' } }), null);
  assert.equal(deriveVerification({ item: { ...ITEM, work: null } }).state, 'not-ready');
  assert.equal(deriveVerification({ item: ITEM, live: { ...LIVE, workStatus: 'in-progress', status: 'In Progress' } }).state, 'not-ready');
  const hidden = deriveVerification({ item: ITEM, live: { visible: false } });
  assert.equal(hidden.state, 'unavailable');
  assert.match(hidden.reasons[0], /not counted as verified/);
});

test('Finished work is ready to verify; closed as Won\'t Do it needs reassessment', () => {
  const ready = deriveVerification({ item: ITEM, live: LIVE });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.checks.find(check => check.id === 'work-done').passed, true);
  for (const resolution of ["Won't Do", 'Duplicate', 'wont fix', 'Declined', 'Won’t Do']) {
    const closed = deriveVerification({ item: ITEM, live: { ...LIVE, resolution } });
    assert.equal(closed.state, 'closed-without-fix', resolution);
    assert.match(closed.reasons[0], /Reassess the plan/);
  }
  assert.equal(isNonFixResolution('Done'), false);
  assert.equal(isNonFixResolution(null), false);
});

test('A recorded verification counts until the work, the criteria or the proof change', () => {
  const record = verified();
  const entry = record.entries[ITEM.actionId];
  const status = new Map([['attachment:9001', { accessible: true, deleted: false }]]);

  const ok = deriveVerification({ item: ITEM, live: LIVE, entry, proofStatus: status });
  assert.equal(ok.state, 'verified');
  assert.equal(ok.checks.every(check => check.passed === true), true);

  // Reopened and finished again after verification.
  const redone = deriveVerification({ item: ITEM, live: { ...LIVE, resolvedAt: '2026-12-12T12:00:00.000Z' }, entry, proofStatus: status });
  assert.equal(redone.state, 'stale');

  // Resolved just after verifying (within the grace period) is not "redone".
  assert.equal(deriveVerification({ item: ITEM, live: { ...LIVE, resolvedAt: '2026-12-12T09:01:00.000Z' }, entry, proofStatus: status }).state, 'verified');

  // Reopened and not done yet.
  const reopened = deriveVerification({ item: ITEM, live: { ...LIVE, workStatus: 'in-progress', status: 'In Progress' }, entry });
  assert.equal(reopened.state, 'not-ready');
  assert.match(reopened.reasons[0], /reopened after it was verified/);

  // Definition of done edited.
  const edited = deriveVerification({ item: { ...ITEM, completionCriteria: 'The retry test passes under load.' }, live: LIVE, entry, proofStatus: status });
  assert.equal(edited.state, 'stale');
  assert.match(edited.reasons[0], /definition of done was changed/);

  // Whitespace and case do not change the fingerprint.
  assert.equal(criteriaFingerprint(ITEM), criteriaFingerprint({ ...ITEM, completionCriteria: '  the RETRY test   passes. ' }));

  // Proof file removed from the work.
  const removed = deriveVerification({ item: ITEM, live: LIVE, entry, proofStatus: new Map([['attachment:9001', { accessible: false, deleted: true }]]) });
  assert.equal(removed.state, 'stale');
  assert.match(removed.reasons[0], /retry-test-report.html/);

  // Proof the viewer cannot open does not change the state.
  assert.equal(deriveVerification({ item: ITEM, live: LIVE, entry, proofStatus: new Map([['attachment:9001', { accessible: false, deleted: false }]]) }).state, 'verified');
});

test('A verification belongs to the work it was made for', () => {
  const record = verified();
  const entry = record.entries[ITEM.actionId];
  const other = deriveVerification({ item: { ...ITEM, work: { issueKey: 'PAY-801', issueId: '801' } }, live: { ...LIVE, key: 'PAY-801' }, entry });
  assert.equal(other.state, 'ready');
  assert.match(other.reasons[1], /earlier verification was recorded against PAY-700/);
});

test('Failed verification needs reassessment until the work is finished again', () => {
  const { record } = recordAttempt(emptyRecord('PAY-10', 'x'), { item: ITEM, live: LIVE, outcome: 'failed', proofs: [], failureReason: 'Only sequential retries are covered.', actor: ACTOR, nowIso: '2026-12-12T09:00:00.000Z' });
  const entry = record.entries[ITEM.actionId];
  const failed = deriveVerification({ item: ITEM, live: LIVE, entry });
  assert.equal(failed.state, 'failed');
  assert.match(failed.reasons[0], /Only sequential retries are covered\. Reassess/);
  assert.doesNotMatch(failed.reasons[0], /\.\./);
  const redone = deriveVerification({ item: ITEM, live: { ...LIVE, resolvedAt: '2026-12-13T09:00:00.000Z' }, entry });
  assert.equal(redone.state, 'ready');
  assert.equal(redone.previousOutcome, 'failed');
});

test('Self-verification is recorded and flagged; revoking keeps the audit trail', () => {
  const record = verified(ITEM, { ...LIVE, assignee: { accountId: 'user-1' } });
  const attempt = currentAttempt(record.entries[ITEM.actionId], 'PAY-700');
  assert.equal(attempt.selfVerified, true);
  const derived = deriveVerification({ item: ITEM, live: LIVE, entry: record.entries[ITEM.actionId] });
  assert.equal(derived.checks.find(check => check.id === 'independent').passed, false);
  assert.match(derived.reasons.join(' '), /second reviewer/);

  const revoked = revokeAttempt(record, { item: ITEM, reason: 'Wrong build', actor: ACTOR, nowIso: '2026-12-12T10:00:00.000Z' });
  assert.equal(revoked.entries[ITEM.actionId].attempts.length, 1);
  assert.equal(revoked.entries[ITEM.actionId].attempts[0].revokeReason, 'Wrong build');
  assert.equal(deriveVerification({ item: ITEM, live: LIVE, entry: revoked.entries[ITEM.actionId] }).state, 'ready');
  assert.equal(revoked.history.at(-1).event, 'revoked');
  assert.throws(() => revokeAttempt(revoked, { item: ITEM, reason: 'x', actor: ACTOR, nowIso: 'y' }), /no verification to withdraw/);
});


// ---------------------------------------------------------------------
// Proof
// ---------------------------------------------------------------------

test('Links and Confluence page references are parsed strictly', () => {
  assert.equal(normalizeLink('https://ci.example.com/run/42'), 'https://ci.example.com/run/42');
  assert.equal(normalizeLink('http://ci.example.com/run/42'), null);
  assert.equal(normalizeLink('javascript:alert(1)'), null);
  assert.equal(normalizeLink('https://user:secret@ci.example.com/'), null);
  assert.equal(normalizeLink('https://localhost/x'), null);
  assert.equal(parseConfluencePageId('https://x.atlassian.net/wiki/spaces/PAY/pages/33001/Runbook'), '33001');
  assert.equal(parseConfluencePageId('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=44'), '44');
  assert.equal(parseConfluencePageId('33001'), '33001');
  assert.equal(parseConfluencePageId('https://x.atlassian.net/wiki/spaces/PAY/overview'), null);
});

test('Proof is validated as the user: it must exist, be visible and not be the change or the work', async () => {
  const jira = fakeJira({ issues: { 'QA-28': { id: '880', key: 'QA-28', summary: 'Regression run', status: 'Passed' } } });
  const confluence = fakeConfluence({ 33001: { title: 'Runbook', version: 7, url: 'https://x/wiki/p' } });
  const context = { changeKey: 'PAY-10', workKey: 'PAY-700', live: LIVE, jiraClient: jira, confluenceClient: confluence };

  const good = await normalizeProofs([
    { kind: 'attachment', ref: '9001' },
    { kind: 'jira', ref: 'qa-28' },
    { kind: 'confluence', ref: 'https://x.atlassian.net/wiki/spaces/PAY/pages/33001/Runbook' },
    { kind: 'link', ref: 'https://ci.example.com/run/42', title: 'CI run 42' },
    { kind: 'jira', ref: 'QA-28' }
  ], context);
  assert.deepEqual(good.errors, []);
  assert.equal(good.proofs.length, 4);
  assert.deepEqual(good.proofs.map(proof => proof.title), ['retry-test-report.html', 'Regression run', 'Runbook', 'CI run 42']);
  assert.equal(good.proofs[2].version, 7);

  // Jira and Confluence links are checked like the native kinds.
  const viaLinks = await normalizeProofs([{ kind: 'link', ref: 'https://x.atlassian.net/browse/QA-28' }, { kind: 'link', ref: 'https://x.atlassian.net/wiki/spaces/PAY/pages/33001/Runbook' }], context);
  assert.deepEqual(viaLinks.proofs.map(proof => proof.kind), ['jira', 'confluence']);

  const cases = [
    [{ kind: 'attachment', ref: '1' }, /not attached to PAY-700/],
    [{ kind: 'jira', ref: 'PAY-10' }, /change itself is not proof/],
    [{ kind: 'jira', ref: 'PAY-700' }, /mitigation work itself is not proof/],
    [{ kind: 'link', ref: 'https://x.atlassian.net/browse/PAY-700' }, /mitigation work itself/],
    [{ kind: 'jira', ref: 'QA-99' }, /does not exist or you cannot see it/],
    [{ kind: 'jira', ref: 'not a key' }, /not a Jira issue key/],
    [{ kind: 'confluence', ref: '999' }, /does not exist or you cannot see it/],
    [{ kind: 'confluence', ref: 'hello' }, /Confluence page/],
    [{ kind: 'link', ref: 'ftp://x' }, /https/],
    [{ kind: 'video', ref: 'x' }, /choose an attachment/]
  ];

  for (const [proof, pattern] of cases) {
    const result = await normalizeProofs([proof], context);
    assert.equal(result.proofs.length, 0, JSON.stringify(proof));
    assert.match(result.errors[0], pattern);
  }

  assert.match((await normalizeProofs(new Array(9).fill({ kind: 'jira', ref: 'QA-28' }), context)).errors[0], /at most 8/);

  const confluenceDown = await normalizeProofs([{ kind: 'confluence', ref: '33001' }], { ...context, confluenceClient: { async getPages() { throw new Error('403'); } } });
  assert.match(confluenceDown.errors[0], /could not be checked/);
});

test('Proof presentation fails closed when access is unconfirmed', () => {
  const jiraProof = { kind: 'jira', ref: 'SEC-1', title: 'Secret review' };
  const missingStatus = presentProof(jiraProof, undefined);
  assert.equal(missingStatus.hidden, true);
  assert.equal(missingStatus.ref, null);
  assert.equal(missingStatus.title, null);
  assert.equal(JSON.stringify(missingStatus).includes('Secret'), false);
  assert.equal(JSON.stringify(missingStatus).includes('SEC-1'), false);

  const unchecked = presentProof(jiraProof, { accessible: null, deleted: false });
  assert.equal(unchecked.hidden, true);
  assert.equal(unchecked.ref, null);
  assert.equal(unchecked.title, null);

  const attachment = presentProof(
    { kind: 'attachment', ref: '9001', issueKey: 'PAY-700', title: 'report.html' },
    undefined
  );
  assert.equal(attachment.hidden, true);
  assert.equal(attachment.ref, null);
  assert.equal(attachment.title, null);

  const link = presentProof(
    { kind: 'link', ref: 'https://ci.example.com/run/42', title: 'CI' },
    undefined
  );
  assert.equal(link.hidden, undefined);
  assert.equal(link.external, true);
  assert.equal(link.ref, 'https://ci.example.com/run/42');
  assert.equal(link.title, 'CI');
});


test('Historical attempt proof is re-checked and hidden when the viewer loses access', async () => {
  const h = await setup({ tracked: 1 });

  h.jira.state.issues['SEC-9'] = {
    id: '990',
    key: 'SEC-9',
    summary: 'Confidential pen test',
    status: 'Done',
    workStatus: 'done'
  };

  const first = await h.call({
    operation: 'verify',
    actionId: h.actions[0],
    outcome: 'verified',
    criteriaConfirmed: true,
    proofs: [{ kind: 'jira', ref: 'SEC-9' }],
    revision: 0
  });
  assert.equal(first.success, true, JSON.stringify(first));

  const revoked = await h.call({
    operation: 'revoke',
    actionId: h.actions[0],
    reason: 'Superseded by a later proof',
    revision: 1
  });
  assert.equal(revoked.success, true, JSON.stringify(revoked));

  const second = await h.call({
    operation: 'verify',
    actionId: h.actions[0],
    outcome: 'verified',
    criteriaConfirmed: true,
    proofs: [{ kind: 'attachment', ref: '9001' }],
    revision: 2
  });
  assert.equal(second.success, true, JSON.stringify(second));

  // The viewer can no longer open the proof recorded in the withdrawn attempt.
  h.jira.state.issues['SEC-9'].hidden = true;

  const analysis = await h.analysis();
  const evidence = analysis.modules.S2.evidence;
  const revokedEvidence = evidence.find(item => item.revokedAt && item.outcome === 'verified');

  assert.ok(revokedEvidence, 'the withdrawn attempt stays in the audit trail');
  const hiddenProof = revokedEvidence.proofs[0];
  assert.equal(hiddenProof.hidden, true);
  assert.equal(hiddenProof.ref, null);
  assert.equal(hiddenProof.title, null);

  const currentEvidence = evidence.find(item => item.current);
  assert.equal(currentEvidence.proofs[0].hidden, undefined);
  assert.equal(currentEvidence.proofs[0].title, 'retry-test-report.html');

  const serialized = JSON.stringify(analysis.modules.S2);
  assert.equal(serialized.includes('SEC-9'), false);
  assert.equal(serialized.includes('Confidential pen test'), false);
});


test('Stored proof is re-checked; proof the user cannot open is shown without its name', async () => {
  const jira = fakeJira({ issues: { 'QA-28': { id: '880', key: 'QA-28', summary: 'Regression run', status: 'Passed' } } });
  const confluence = fakeConfluence({ 33001: { title: 'Runbook', version: 9, url: 'https://x/wiki/p' } });
  const proofs = [
    { kind: 'attachment', ref: '9001', issueKey: 'PAY-700', title: 'report' },
    { kind: 'attachment', ref: '9002', issueKey: 'PAY-700', title: 'old.log' },
    { kind: 'jira', ref: 'QA-28', title: 'x' },
    { kind: 'jira', ref: 'SEC-1', title: 'Secret review' },
    { kind: 'confluence', ref: '33001', title: 'Runbook', version: 7 },
    { kind: 'link', ref: 'https://ci.example.com/run/42', title: 'CI' }
  ];
  const { status, warnings } = await checkStoredProofs(proofs, { workByKey: new Map([['PAY-700', LIVE]]), jiraClient: jira, confluenceClient: confluence });
  assert.deepEqual(warnings, []);
  assert.equal(status.get('attachment:9001').accessible, true);
  assert.equal(status.get('attachment:9002').deleted, true);
  assert.equal(status.get('jira:QA-28').detail, 'Now: Passed');
  assert.equal(status.get('jira:SEC-1').accessible, false);
  assert.match(status.get('confluence:33001').detail, /version 7 → 9/);
  assert.equal(status.get('link:https://ci.example.com/run/42').external, true);

  const hidden = presentProof(proofs[3], status.get('jira:SEC-1'));
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.title, null);
  assert.equal(hidden.ref, null);
  assert.equal(JSON.stringify(hidden).includes('Secret'), false);

  const down = await checkStoredProofs(proofs, { workByKey: new Map(), jiraClient: { async fetchWork() { throw new Error('x'); } }, confluenceClient: { async getPages() { throw new Error('x'); } } });
  assert.deepEqual(down.warnings.map(item => item.code), ['PROOF_CHECK_UNAVAILABLE', 'CONFLUENCE_UNAVAILABLE']);
  assert.equal(down.status.get('jira:QA-28').accessible, null);
});


// ---------------------------------------------------------------------
// M4 / M5 / S1 consistency
// ---------------------------------------------------------------------

test('M4 counts finished plan work only once it is verified; without S2 nothing changes', () => {
  const action = { id: 'a', status: 'proposed', trackedBy: [] };
  const entry = state => ({ actions: { a: { decision: 'planned', issueKey: 'PAY-700', workStatus: 'done', ...(state ? { verification: { state, label: state } } : {}) } } });
  assert.equal(applyPlanTracking([action], entry(null))[0].status, 'done');
  assert.equal(applyPlanTracking([action], entry('verified'))[0].status, 'done');
  assert.equal(applyPlanTracking([action], entry('ready'))[0].status, 'in-progress');
  assert.equal(applyPlanTracking([action], entry('stale'))[0].status, 'in-progress');
  assert.equal(applyPlanTracking([action], entry('failed'))[0].status, 'proposed');
  assert.equal(applyPlanTracking([action], entry('closed-without-fix'))[0].status, 'proposed');
  assert.equal(applyPlanTracking([action], entry('ready'))[0].plan.verification.state, 'ready');
  // Other connected work that is done still counts.
  assert.equal(applyPlanTracking([{ ...action, status: 'done' }], entry('failed'))[0].status, 'done');
});

test('Registry: S2 depends on S1 and M4, and M5 reads it optionally', () => {
  assert.deepEqual(getModuleDefinition('S2').dependencies, ['S1', 'M4']);
  assert.equal(getModuleDefinition('S2').type, 'workflow');
  assert.deepEqual(getOptionalModuleDependencies('M5'), ['M3', 'S1', 'S2']);
  const plain = runAnalysis(persistedSnapshot(), { modules: ['S2'] });
  assert.equal(plain.modules.S2.status, 'not_executed');
});

test('End to end: finished must-do work keeps release blocked until verified with proof', async () => {
  const h = await setup();

  const before = await h.analysis();
  assert.equal(validateModuleResult(before.modules.S2).valid, true);
  assert.equal(before.modules.S2.summary.counts.ready, 2);
  assert.equal(before.modules.S2.summary.stage, 'verifying');
  assert.ok(before.modules.S2.findings.some(finding => finding.id === 'S2:must-do-unverified' && finding.severity === 'high'));
  assert.equal(before.modules.M5.data.verdict.verdict, 'blocked');
  assert.ok(before.modules.M5.data.conditions.some(condition => condition.gate === 'blocker' && /not verified yet/.test(condition.reason)));
  assert.equal(before.modules.M5.summary.verification.ready, 2);
  assert.ok(before.modules.M5.limitations.some(item => item.code === 'VERIFICATION_COVERS_PLAN_ONLY'));
  assert.equal(before.modules.M5.limitations.some(item => item.code === 'NO_VERIFICATION_ENGINE'), false);
  const m4Before = before.modules.M4.data.actions.find(action => action.id === h.actions[0]);
  assert.equal(m4Before.status, 'in-progress');
  assert.equal(before.modules.S1.data.items.find(item => item.actionId === h.actions[0]).verification.state, 'ready');

  let revision = 0;
  for (const actionId of h.actions) {
    const response = await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: [{ kind: 'attachment', ref: '9001' }], revision });
    assert.equal(response.success, true, JSON.stringify(response.error));
    revision = response.revision;
  }

  const after = await h.analysis();
  assert.equal(after.modules.S2.summary.counts.verified, 2);
  assert.equal(after.modules.M4.data.actions.find(action => action.id === h.actions[0]).status, 'done');
  assert.ok(after.modules.M5.data.readinessScore > before.modules.M5.data.readinessScore);
  assert.equal(after.modules.M5.data.conditions.some(condition => /not verified yet/.test(condition.reason)), false);
  assert.ok(after.modules.M5.data.conditions.some(condition => condition.reason === 'Verified mitigation work covers this risk.'));
  assert.ok(after.modules.S2.data.risks.some(risk => risk.status === 'verified'));
  assert.ok(after.modules.S2.graphOverlay.annotations.some(annotation => annotation.kind === 'verification-status' && annotation.tone === 'passed'));
  assert.ok(after.modules.S2.evidence.every(item => item.kind === 'verification-result' && item.proofs.length === 1));
  assert.equal(after.modules.M5.data.decisionRecord.verificationRevision, 2);
});

test('Failed verification sends the action back; the plan offers follow-up work', async () => {
  const h = await setup({ tracked: 1 });
  const failed = await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'failed', failureReason: 'Parallel requests are not covered.', revision: 0 });
  assert.equal(failed.success, true);
  const analysis = await h.analysis();
  assert.equal(analysis.modules.S2.summary.stage, 'needs-reassessment');
  assert.ok(analysis.modules.S2.findings.some(finding => finding.id.startsWith('S2:reassess:')));
  assert.ok(analysis.modules.S1.findings.some(finding => finding.id === 'S1:reassess'));
  assert.equal(analysis.modules.S1.summary.counts.needsReassessment, 1);
  assert.notEqual(analysis.modules.M4.data.actions.find(action => action.id === h.actions[0]).status, 'done');
  assert.ok(analysis.modules.M5.data.conditions.some(condition => /did not pass/.test(condition.reason)));
});

test('Work closed as Won\'t Do cannot be verified and needs reassessment', async () => {
  const h = await setup({ tracked: 1, issueOverrides: { 0: { resolution: "Won't Do" } } });
  const analysis = await h.analysis();
  assert.equal(analysis.modules.S2.data.items.find(item => item.actionId === h.actions[0]).state, 'closed-without-fix');
  const response = await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: [{ kind: 'attachment', ref: '9001' }], revision: 0 });
  assert.equal(response.error.code, 'NOT_VERIFIABLE');
});

test('S1 stage becomes verified when every planned action is done and verified', async () => {
  const { planStage } = await import('../src/modules/mitigation-management/services/mitigation.service.js');
  const counts = { progressTotal: 2, progressDone: 2, tracked: 2, verificationActive: true, verified: 2 };
  assert.equal(planStage(counts), 'verified');
  assert.equal(planStage({ ...counts, verified: 1 }), 'awaiting-verification');
  assert.equal(planStage({ ...counts, verificationActive: false, verified: 0 }), 'awaiting-verification');
});
