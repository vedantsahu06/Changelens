/**
 * S2 — Verification Engine: request handler (verify, revoke,
 * check-proof), the combined workflow loader, the release response,
 * S1 follow-up work, Jira / Confluence clients, Rovo, manifest, prompt
 * and panel selectors.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { JiraWorkClient } from '../src/modules/mitigation-management/services/jira-work.service.js';
import { createMitigationRequestHandler } from '../src/modules/mitigation-management/services/mitigation-request.service.js';
import { createVerificationRequestHandler } from '../src/modules/verification/services/verification-request.service.js';
import { createVerificationWorkflowLoader } from '../src/modules/verification/services/workflow-loader.service.js';
import { VerificationRepository } from '../src/modules/verification/repositories/verification.repository.js';
import { ConfluenceProofClient } from '../src/modules/verification/services/confluence-proof.client.js';
import { createReleaseConfidenceRequestHandler } from '../src/modules/release-confidence/services/release-confidence-request.service.js';
import { serializeVerificationForRovo } from '../src/rovo/services/verification-serializer.service.js';
import { createGetVerificationStatusAction } from '../src/rovo/services/verification-action.service.js';
import { RovoAuthorizationService } from '../src/rovo/services/authorization.service.js';

import {
  selectVerification,
  describeVerification,
  validateDraft,
  draftPayload,
  emptyDraft,
  selectVerificationOverlay
} from '../static/hello-world/src/utils/verificationSelectors.js';
import { selectMitigationTracker } from '../static/hello-world/src/utils/mitigationSelectors.js';

import { setup, pick, QUIET, CONTEXT } from './helpers/s2-fixture.mjs';
import { baseAnalysis, memoryStorage } from './helpers/s1-fixture.mjs';
import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';


const PROOF = [{ kind: 'attachment', ref: '9001' }];

const strip = text => text.replace(/\r\n/g, '\n');


// ---------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------

test('Requests need issue context, an account, a known operation and readable permissions', async () => {
  const h = await setup({ tracked: 1 });
  const handle = createVerificationRequestHandler({ verificationRepository: h.verificationRepository, jiraClient: h.jira, confluenceClient: h.confluence, loadWorkflow: h.loadWorkflow, logger: QUIET });
  assert.equal((await handle({ payload: { operation: 'verify' }, context: {} })).error.code, 'ISSUE_CONTEXT_UNAVAILABLE');
  assert.equal((await handle({ payload: { operation: 'verify' }, context: { extension: CONTEXT.extension } })).error.code, 'AUTHENTICATION_REQUIRED');
  assert.equal((await handle({ payload: { operation: 'delete' }, context: CONTEXT })).error.code, 'INVALID_OPERATION');

  const blind = await setup({ tracked: 1 });
  blind.jira.getPermissions = async () => { throw new Error('x'); };
  assert.equal((await blind.call({ operation: 'verify', actionId: blind.actions[0] })).error.code, 'PERMISSIONS_UNAVAILABLE');
});

test('Concurrent verification saves from the same revision cannot both commit', async () => {
  const repository = new VerificationRepository({ storage: memoryStorage() });

  const [first, second] = await Promise.all([
    repository.save('PAY-10', { issueKey: 'PAY-10', entries: { a: 1 }, history: [] }, 0),
    repository.save('PAY-10', { issueKey: 'PAY-10', entries: { b: 1 }, history: [] }, 0)
  ]);

  const saved = [first, second].filter(result => result.saved);
  assert.equal(saved.length, 1, 'exactly one concurrent writer wins');

  const conflict = [first, second].find(result => !result.saved);
  assert.equal(conflict.current.revision, 1);

  const finalRecord = await repository.get('PAY-10');
  assert.equal(finalRecord.revision, 1);
  assert.deepEqual(finalRecord.entries, saved[0].record.entries);
});


test('Recording verification needs edit permission, a confirmed definition of done and proof', async () => {
  const readOnly = await setup({ tracked: 1, permissions: { browse: true, edit: false } });
  assert.equal((await readOnly.call({ operation: 'verify', actionId: readOnly.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 })).error.code, 'FORBIDDEN');

  const h = await setup({ tracked: 1 });
  const id = h.actions[0];
  assert.equal((await h.call({ operation: 'verify', actionId: id, outcome: 'maybe', revision: 0 })).error.code, 'INVALID_OUTCOME');
  assert.equal((await h.call({ operation: 'verify', actionId: id, outcome: 'verified', proofs: PROOF, revision: 0 })).error.code, 'CRITERIA_NOT_CONFIRMED');
  assert.equal((await h.call({ operation: 'verify', actionId: id, outcome: 'verified', criteriaConfirmed: true, proofs: [], revision: 0 })).error.code, 'PROOF_REQUIRED');
  assert.equal((await h.call({ operation: 'verify', actionId: id, outcome: 'failed', failureReason: ' ', revision: 0 })).error.code, 'REASON_REQUIRED');
  const invalid = await h.call({ operation: 'verify', actionId: id, outcome: 'verified', criteriaConfirmed: true, proofs: [{ kind: 'jira', ref: 'PAY-700' }], revision: 0 });
  assert.equal(invalid.error.code, 'PROOF_INVALID');
  assert.match(invalid.error.message, /mitigation work itself/);
  assert.equal((await h.call({ operation: 'verify', actionId: 'M4:action:nope', outcome: 'failed', failureReason: 'x y z', revision: 0 })).error.code, 'ACTION_NOT_FOUND');
  assert.equal(await h.revision(), 0, 'nothing was stored');

  const ok = await h.call({ operation: 'verify', actionId: id, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, note: '  Replayed 50 times. ', revision: 0 });
  assert.equal(ok.success, true);
  assert.equal(ok.revision, 1);
  const stored = await h.verificationRepository.get('PAY-10');
  const attempt = stored.entries[id].attempts[0];
  assert.equal(attempt.note, 'Replayed 50 times.');
  assert.equal(attempt.by.displayName, 'Riley');
  assert.equal(attempt.workKey, 'PAY-700');
  assert.equal(attempt.proofs[0].title, 'retry-test-report.html');
  assert.equal(stored.history[0].event, 'verified');

  // Already verified: nothing left to verify until something changes.
  assert.equal((await h.call({ operation: 'verify', actionId: id, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 1 })).error.code, 'NOT_VERIFIABLE');
});

test('Unfinished, dropped or unplanned work cannot be verified', async () => {
  const h = await setup({ tracked: 1, issueOverrides: { 0: { workStatus: 'in-progress', status: 'In Progress' } } });
  const pending = await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  assert.equal(pending.error.code, 'NOT_VERIFIABLE');
  assert.match(pending.error.message, /In Progress/);

  const record = await h.planRepository.get('PAY-10');
  const untracked = record.items.find(item => !item.work);
  assert.equal((await h.call({ operation: 'verify', actionId: untracked.actionId, outcome: 'failed', failureReason: 'not done', revision: 0 })).error.code, 'NOT_VERIFIABLE');

  const dropped = { ...record, items: record.items.map(item => item.actionId === untracked.actionId ? { ...item, decision: 'dropped', dropReason: 'x' } : item) };
  await h.planRepository.save('PAY-10', dropped, record.revision);
  assert.equal((await h.call({ operation: 'verify', actionId: untracked.actionId, outcome: 'failed', failureReason: 'not done', revision: 0 })).error.code, 'ACTION_DROPPED');

  await h.planRepository.remove('PAY-10');
  assert.equal((await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'failed', failureReason: 'x y', revision: 0 })).error.code, 'NO_APPROVED_PLAN');
});

test('A stale revision is a conflict; the assignee verifying is allowed and flagged', async () => {
  const h = await setup({ tracked: 2, me: { accountId: 'user-1', displayName: 'Riley' } });
  h.jira.state.issues['PAY-701'].assignee = { accountId: 'user-1', displayName: 'Riley' };
  const first = await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  assert.equal(first.success, true);
  const stale = await h.call({ operation: 'verify', actionId: h.actions[1], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  assert.equal(stale.error.code, 'CONFLICT');
  assert.equal(stale.revision, 1);
  const self = await h.call({ operation: 'verify', actionId: h.actions[1], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 1 });
  assert.equal(self.success, true);
  assert.equal(self.selfVerified, true);
  assert.match(self.message, /second reviewer/);
  const analysis = await h.analysis();
  assert.equal(analysis.modules.S2.summary.counts.selfVerified, 1);
  assert.ok(analysis.modules.S2.findings.some(finding => finding.id === 'S2:self-verified'));
});

test('Revoke needs a reason and keeps the record; check-proof previews proof', async () => {
  const h = await setup({ tracked: 1, pages: { 33001: { title: 'Runbook', version: 3, url: 'https://x/wiki/p' } } });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  assert.equal((await h.call({ operation: 'revoke', actionId: h.actions[0], reason: '', revision: 1 })).error.code, 'REASON_REQUIRED');
  assert.equal((await h.call({ operation: 'revoke', actionId: h.actions[0], reason: 'Wrong build tested', revision: 0 })).error.code, 'CONFLICT');
  const revoked = await h.call({ operation: 'revoke', actionId: h.actions[0], reason: 'Wrong build tested', revision: 1 });
  assert.equal(revoked.success, true);
  assert.equal((await h.call({ operation: 'revoke', actionId: h.actions[0], reason: 'again', revision: 2 })).error.code, 'NOTHING_TO_REVOKE');
  const analysis = await h.analysis();
  const item = analysis.modules.S2.data.items.find(entry => entry.actionId === h.actions[0]);
  assert.equal(item.state, 'ready');
  assert.equal(item.history[0].revokeReason, 'Wrong build tested');
  assert.equal(analysis.modules.S2.evidence[0].revokeReason, 'Wrong build tested');

  const preview = await h.call({ operation: 'check-proof', actionId: h.actions[0], proof: { kind: 'confluence', ref: 'https://x.atlassian.net/wiki/spaces/A/pages/33001/R' } });
  assert.equal(preview.proof.title, 'Runbook');
  assert.equal((await h.call({ operation: 'check-proof', actionId: h.actions[0], proof: { kind: 'jira', ref: 'PAY-10' } })).error.code, 'PROOF_INVALID');
});

test('Storage problems change nothing and never count anything as verified', async () => {
  const h = await setup({ tracked: 1 });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  const original = h.verificationRepository.get.bind(h.verificationRepository);
  h.verificationRepository.get = async () => { throw new Error('kvs down'); };
  const state = await h.loadWorkflow('PAY-10');
  assert.equal(state.S2.storageAvailable, false);
  assert.equal(state.S2.items[h.actions[0]].state, 'ready');
  assert.equal(state.S1.tracking.actions[h.actions[0]].verification.state, 'ready');
  const analysis = baseAnalysis(pick(state));
  assert.equal(analysis.modules.S2.status, 'partial');
  assert.ok(analysis.modules.S2.limitations.some(item => item.code === 'VERIFICATION_STORAGE_UNAVAILABLE'));
  assert.equal((await h.call({ operation: 'revoke', actionId: h.actions[0], reason: 'abc', revision: 1 })).error.code, 'STORAGE_UNAVAILABLE');
  h.verificationRepository.get = original;

  h.verificationRepository.save = async () => { throw new Error('boom secret'); };
  const failed = await h.call({ operation: 'revoke', actionId: h.actions[0], reason: 'abc', revision: 1 });
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.doesNotMatch(failed.error.message, /secret/);
});

test('Without an approved plan the loader adds nothing', async () => {
  const loader = createVerificationWorkflowLoader({
    loadMitigation: async () => ({ S1: null, access: { canApprove: true }, warnings: [] }),
    verificationRepository: { async get() { throw new Error('not called'); } },
    jiraClient: {},
    confluenceClient: {},
    logger: QUIET
  });
  const state = await loader('PAY-10');
  assert.equal(state.S2, null);
  assert.equal(state.S1, null);
});


// ---------------------------------------------------------------------
// Release response and S1 follow-up work
// ---------------------------------------------------------------------

test('The release response carries S2 and the verify permission', async () => {
  const h = await setup({ tracked: 1 });
  const stored = { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: createSnapshot() };
  const snapshotRepository = { async getLatest() { return stored; }, async get() { return stored; } };
  const incidentMemoryHandler = async () => ({ success: true, result: baseAnalysis().modules.M2 });
  const handle = createReleaseConfidenceRequestHandler({ snapshotRepository, incidentMemoryHandler, loadWorkflow: h.loadWorkflow, logger: QUIET });
  const response = await handle({ payload: {}, context: CONTEXT });
  assert.equal(response.success, true);
  assert.equal(response.verification.module, 'S2');
  assert.equal(response.mitigationAccess.canVerify, true);
  assert.equal(response.result.summary.verification.ready, 1);
});

test('Follow-up work: rework-item releases the failed issue and creates new work once', async () => {
  const h = await setup({ tracked: 1 });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'failed', failureReason: 'Parallel requests not covered.', revision: 0 });

  const created = [];
  const jira = {
    ...h.jira,
    async getIssue(key) { return { id: '10010', key, projectId: '1', projectKey: 'PAY', isSubtask: false }; },
    async findExistingWork() { return [{ key: 'PAY-700', id: '700', actionId: h.actions[0], labels: [] }]; },
    async resolveWorkType() { return { issueTypeId: '5', issueTypeName: 'Subtask', kind: 'subtask', fields: new Set(['labels']), priorities: [] }; },
    async createIssue(fields) { created.push(fields); return { id: '900', key: 'PAY-900' }; }
  };
  const mitigation = createMitigationRequestHandler({ planRepository: h.planRepository, jiraClient: jira, analyzeChange: async () => ({}), logger: QUIET });
  const record = await h.planRepository.get('PAY-10');
  const response = await mitigation({ payload: { operation: 'rework-item', actionId: h.actions[0], revision: record.revision }, context: CONTEXT });
  assert.equal(response.success, true, JSON.stringify(response.error));
  assert.equal(response.released, 'PAY-700');
  assert.deepEqual(response.created.map(entry => entry.issueKey), ['PAY-900']);
  assert.equal(created.length, 1, 'the released issue is not re-attached; one new issue');
  assert.match(response.notes[0], /PAY-700 is no longer tracked/);

  h.jira.state.issues['PAY-900'] = { id: '900', key: 'PAY-900', summary: 'follow-up', status: 'To Do', workStatus: 'todo', attachments: [] };
  const analysis = await h.analysis();
  const item = analysis.modules.S2.data.items.find(entry => entry.actionId === h.actions[0]);
  assert.equal(item.state, 'not-ready');
  assert.equal(item.history[0].outcome, 'failed');

  const stale = await mitigation({ payload: { operation: 'rework-item', actionId: h.actions[0], revision: 1 }, context: CONTEXT });
  assert.equal(stale.error.code, 'CONFLICT');
});


// ---------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------

test('Jira client reads resolution, attachments and the current user', async () => {
  const requestJira = async path => {
    const value = path.value ?? String(path);
    if (/bulkfetch/.test(value)) {
      return { ok: true, status: 200, json: async () => ({ issues: [{ id: '700', key: 'PAY-700', fields: { summary: 's', status: { name: 'Done', statusCategory: { key: 'done' } }, resolution: { name: "Won't Do" }, resolutiondate: '2026-12-11T10:00:00.000+0000', attachment: [{ id: 9001, filename: 'report.html', size: 10, mimeType: 'text/html', author: { displayName: 'Dev' } }, { filename: 'no id' }] } }] }) };
    }
    if (/myself/.test(value)) return { ok: true, status: 200, json: async () => ({ accountId: 'u1', displayName: 'Riley' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const client = new JiraWorkClient({ requestJira });
  const live = (await client.fetchWork(['700'])).issues.get('PAY-700');
  assert.equal(live.resolution, "Won't Do");
  assert.deepEqual(live.attachments.map(file => [file.id, file.filename, file.author]), [['9001', 'report.html', 'Dev']]);
  assert.deepEqual(await client.getMyself(), { accountId: 'u1', displayName: 'Riley' });
});

test('Confluence client reads pages as the user in one call and reports access problems', async () => {
  const calls = [];
  const client = new ConfluenceProofClient({
    requestConfluence: async path => {
      calls.push(path.value ?? String(path));
      return { ok: true, status: 200, json: async () => ({ _links: { base: 'https://x.atlassian.net/wiki' }, results: [{ id: '33001', title: 'Runbook', version: { number: 4, createdAt: '2026-12-01' }, _links: { webui: '/spaces/A/pages/33001' } }] }) };
    }
  });
  const pages = await client.getPages(['33001', '44', '33001']);
  assert.equal(calls.length, 1);
  assert.equal(pages.get('33001').url, 'https://x.atlassian.net/wiki/spaces/A/pages/33001');
  assert.equal(pages.has('44'), false);
  assert.equal((await client.getPages([])).size, 0);
  const denied = new ConfluenceProofClient({ requestConfluence: async () => ({ ok: false, status: 403, json: async () => ({}) }) });
  await assert.rejects(denied.getPages(['1']), error => error.code === 'CONFLUENCE_UNAVAILABLE' && /cannot read Confluence/.test(error.message));
});


// ---------------------------------------------------------------------
// Rovo
// ---------------------------------------------------------------------

function rovoAuthorization() {
  const service = new RovoAuthorizationService({ requestJira: async () => ({ ok: true, json: async () => ({}) }) });
  service.authorizeIssue = async (issueKey, context) => (context?.principal?.accountId
    ? { authorized: true, accountId: context.principal.accountId, issueKey, issueId: '10010' }
    : { authorized: false, code: 'AUTHENTICATION_REQUIRED', message: 'An authenticated user context is required.' });
  return service;
}

test('Rovo reads verification in plain words, without internal IDs or hidden proof', async () => {
  const h = await setup({ tracked: 2 });
  h.jira.state.issues['SEC-9'] = { id: '990', key: 'SEC-9', summary: 'Confidential pen test', status: 'Done', workStatus: 'done' };
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: [...PROOF, { kind: 'jira', ref: 'SEC-9' }], revision: 0 });
  await h.call({ operation: 'verify', actionId: h.actions[1], outcome: 'failed', failureReason: 'Alert never fired.', revision: 1 });
  h.jira.state.issues['SEC-9'].hidden = true;

  const analysis = await h.analysis();
  const view = serializeVerificationForRovo({ verification: analysis.modules.S2, mitigation: analysis.modules.S1 });
  assert.equal(view.active, true);
  assert.match(view.progress, /1 of \d+ planned actions verified/);
  assert.equal(view.needReassessment, 1);
  const first = view.actions.find(action => action.verification === 'Verified with proof');
  assert.ok(first.proof.includes('A proof you cannot open'));
  assert.ok(view.actions.some(action => action.failedBecause === 'Alert never fired.'));
  const text = JSON.stringify(view);
  assert.equal(text.includes('M4:action:'), false);
  assert.equal(text.includes('Confidential'), false);
  assert.match(view.howToVerify, /cannot verify on its own/);

  assert.equal(serializeVerificationForRovo({ verification: null, mitigation: null }).active, false);

  const action = createGetVerificationStatusAction({
    authorizationService: rovoAuthorization(),
    snapshotRepository: { async getLatest() { return { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: createSnapshot() }; } },
    contextDiscoveryService: {},
    requestHandler: async () => ({ success: true, remediation: analysis.modules.M4, mitigation: analysis.modules.S1, verification: analysis.modules.S2 }),
    logger: QUIET
  });
  const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';
  const context = { principal: { accountId: 'user-1' }, installation: { contexts: [{ cloudId: CLOUD_ID }] } };
  const result = await action(
    { issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } },
    context
  );
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.module, 'S2');
  assert.equal((await action({ issueKey: 'bad' }, context)).success, false);
  assert.equal((await action({ issueKey: 'PAY-10' }, {})).success, false);
});

test('Manifest registers the read-only S2 action and the prompt forbids recording verification', () => {
  const manifest = strip(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
  const index = strip(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'));
  const prompt = strip(readFileSync(new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url), 'utf8'));

  assert.match(manifest, /key: rovo-verify-handler\n\s+handler: index\.getVerificationStatusForRovo/);
  assert.match(manifest, /key: get-verification-status\n\s+name: Get verification status\n\s+function: rovo-verify-handler\n\s+actionVerb: GET/);
  assert.match(manifest, /- get-verification-status\n/);
  const description = manifest.match(/key: get-verification-status[\s\S]*?description: >\n([\s\S]*?)\n\s+inputs:/)[1].replace(/\s+/g, ' ').trim();
  assert.ok(description.length <= 255, `${description.length}`);
  assert.ok('rovo-verify-handler'.length <= 23);
  assert.match(index, /registerVerificationResolvers\(resolver\)/);
  assert.match(index, /getVerificationStatusForRovo/);

  assert.match(prompt, /You cannot record or withdraw\n\s*verification/);
  assert.match(prompt, /Finished but unverified must-do work\n\s*keeps the release blocked/);
  assert.doesNotMatch(prompt, /M3, S2 or S3/);
  assert.match(prompt, /Only claim M3\s+execution when analyze-governance succeeds/);
});


// ---------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------

test('Panel: verification model, groups and form validation', async () => {
  assert.equal(selectVerification({ status: 'loading' }, { status: 'loading' }).status, 'loading');
  assert.equal(selectVerification({ status: 'ready', result: null }, { status: 'ready', result: null }).status, 'inactive');

  const h = await setup({ tracked: 2 });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  await h.call({ operation: 'verify', actionId: h.actions[1], outcome: 'failed', failureReason: 'Alert never fired.', revision: 1 });
  const analysis = await h.analysis();
  const mitigation = { status: 'ready', result: analysis.modules.S1, access: { canVerify: true, canApprove: true } };
  const verification = { status: 'ready', result: analysis.modules.S2 };

  const model = selectVerification(verification, mitigation);
  assert.equal(model.status, 'active');
  assert.equal(model.verified, 1);
  assert.equal(model.stage, 'needs-reassessment');
  assert.equal(model.stageTone, 'danger');
  assert.deepEqual(model.groups.map(group => group.id), ['attention', 'waiting', 'verified']);
  assert.equal(model.groups[0].items[0].actionId, h.actions[1], 'reassessment first');
  assert.ok(model.chips.some(chip => chip.id === 'reassess'));
  assert.match(describeVerification(verification, mitigation), /1 of \d+ verified/);
  assert.ok(selectVerificationOverlay(analysis.modules.S2).annotations.length > 0);

  // S1 tracker shows verification on done work and offers follow-up work.
  const tracker = selectMitigationTracker(mitigation, { status: 'ready', result: analysis.modules.M4 });
  const verifiedRow = tracker.items.find(item => item.actionId === h.actions[0]);
  const failedRow = tracker.items.find(item => item.actionId === h.actions[1]);
  assert.equal(verifiedRow.statusLabel, 'Done · verified');
  assert.equal(failedRow.statusLabel, 'Verification failed');
  assert.equal(failedRow.needsReassessment, true);
  assert.ok(tracker.chips.some(chip => chip.id === 'reassess'));

  const item = model.items[0];
  const draft = emptyDraft();
  assert.deepEqual(validateDraft(draft), ['Confirm that the outcome meets the definition of done.', 'Add proof a reviewer can open.']);
  const ready = { ...draft, criteriaConfirmed: true, attachmentIds: ['9001'], proofs: [{ kind: 'link', ref: 'https://ci/x', label: 'CI' }] };
  assert.deepEqual(validateDraft(ready), []);
  assert.deepEqual(draftPayload(ready, item, 3).proofs, [{ kind: 'attachment', ref: '9001' }, { kind: 'link', ref: 'https://ci/x', title: 'CI' }]);
  const failed = { ...draft, outcome: 'failed', failureReason: '' };
  assert.deepEqual(validateDraft(failed), ['Say what did not meet the definition of done.']);
  const payload = draftPayload({ ...failed, failureReason: ' Broke ', criteriaConfirmed: true }, item, 3);
  assert.equal(payload.criteriaConfirmed, false);
  assert.equal(payload.failureReason, 'Broke');
  assert.equal(payload.revision, 3);
});
