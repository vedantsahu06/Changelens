/**
 * S3 — Knowledge Retention integration: request handler (retain,
 * withdraw), release response, M2/M4 ingestion, Rovo action and prompt,
 * manifest registration and panel selectors.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import {
  createIncidentMemoryRequestHandler
} from '../src/modules/incident-memory/index.js';
import {
  createReleaseConfidenceRequestHandler
} from '../src/modules/release-confidence/services/release-confidence-request.service.js';
import {
  runAnalysis
} from '../src/orchestrator/analysis.orchestrator.js';
import {
  compareStrategies
} from '../src/modules/remediation/services/strategy.service.js';
import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';
import {
  createGetRetainedKnowledgeAction
} from '../src/rovo/services/knowledge-action.service.js';
import {
  serializeKnowledgeForRovo
} from '../src/rovo/services/knowledge-serializer.service.js';
import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';
import {
  selectKnowledge,
  describeKnowledge,
  selectKnowledgeOverlay,
  validateRetentionDraft,
  emptyRetentionDraft,
  retentionPayload,
  withdrawPayload,
  operationMessage,
  proofLine
} from '../static/hello-world/src/utils/knowledgeSelectors.js';

import { setup, QUIET, CONTEXT, pickAll } from './helpers/s3-fixture.mjs';
import { persistedSnapshot } from './helpers/s1-fixture.mjs';
import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';


const PROOF = [{ kind: 'attachment', ref: '9001' }];

const strip = text => text.replace(/\r\n/g, '\n');


function snapshotForAnotherIssue(issueKey = 'PAY-20') {

  const base = createSnapshot();

  return {
    ...base,
    issueKey,
    persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID },
    context: {
      ...base.context,
      jira: {
        ...base.context.jira,
        issue: {
          ...base.context.jira.issue,
          id: '10020',
          key: issueKey,
          summary: 'Add payment retry idempotency guard to prevent duplicate charges',
          description: 'Retry failed payment requests after gateway timeouts without duplicate processing.'
        }
      }
    }
  };

}


function reorderKeysDeep(value) {

  if (Array.isArray(value)) return value.map(reorderKeysDeep);

  if (value && typeof value === 'object') {
    const next = {};
    for (const key of Object.keys(value).sort().reverse()) {
      next[key] = reorderKeysDeep(value[key]);
    }
    return next;
  }

  return value;

}


function legacyChecksum(record) {

  return createHash('sha256')
    .update(JSON.stringify({
      issueKey: record.issueKey,
      entries: record.entries,
      history: record.history
    }))
    .digest('hex');

}


function rovoAuthorization() {

  const service = new RovoAuthorizationService({ requestJira: async () => ({ ok: true, json: async () => ({}) }) });

  service.authorizeIssue = async (issueKey, context) => (context?.principal?.accountId
    ? { authorized: true, accountId: context.principal.accountId, issueKey, issueId: '10010' }
    : { authorized: false, code: 'AUTHENTICATION_REQUIRED', message: 'An authenticated user context is required.' });

  return service;

}


// ---------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------

test('Knowledge requests need context, auth, a known operation and permission to edit', async () => {

  const h = await setup({ tracked: 1 });

  assert.equal((await h.handleKnowledge({ payload: { operation: 'retain' }, context: {} })).error.code, 'ISSUE_CONTEXT_UNAVAILABLE');
  assert.equal((await h.handleKnowledge({ payload: { operation: 'retain' }, context: { extension: CONTEXT.extension } })).error.code, 'AUTHENTICATION_REQUIRED');
  assert.equal((await h.callKnowledge({ operation: 'delete' })).error.code, 'INVALID_OPERATION');

  const readOnly = await setup({ tracked: 1, permissions: { browse: true, edit: false } });
  await readOnly.call({ operation: 'verify', actionId: readOnly.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  assert.equal((await readOnly.callKnowledge({ operation: 'retain', actionId: readOnly.actions[0], signOff: true, revision: 0 })).error.code, 'FORBIDDEN');

  const blind = await setup({ tracked: 1 });
  blind.jira.getPermissions = async () => { throw new Error('x'); };
  assert.equal((await blind.callKnowledge({ operation: 'retain', actionId: blind.actions[0], signOff: true, revision: 0 })).error.code, 'PERMISSIONS_UNAVAILABLE');
});


test('Unverified drafts are rejected; sign-off is required; retain is idempotent and revisioned', async () => {

  const h = await setup({ tracked: 2 });
  const [first, second] = h.actions;

  // Unverified work cannot be retained.
  const draft = await h.callKnowledge({ operation: 'retain', actionId: first, signOff: true, revision: 0 });
  assert.equal(draft.error.code, 'NOT_VERIFIED');
  assert.equal(await h.knowledgeRepository.get('PAY-10'), null, 'nothing stored');

  await h.call({ operation: 'verify', actionId: first, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, note: 'Replayed 50 times.', revision: 0 });
  await h.call({ operation: 'verify', actionId: second, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 1 });

  const noSignOff = await h.callKnowledge({ operation: 'retain', actionId: first, revision: 0 });
  assert.equal(noSignOff.error.code, 'SIGN_OFF_REQUIRED');
  assert.equal((await h.callKnowledge({ operation: 'retain', actionId: 'M4:action:nope', signOff: true, revision: 0 })).error.code, 'ACTION_NOT_FOUND');

  const retained = await h.callKnowledge({
    operation: 'retain',
    actionId: first,
    lesson: '  Use idempotency keys on every retry attempt.  ',
    signOff: true,
    revision: 0
  });
  assert.equal(retained.success, true, JSON.stringify(retained.error));
  assert.equal(retained.revision, 1);
  assert.equal(retained.alreadyRetained, false);
  assert.match(retained.message, /retained for future changes/);

  const record = await h.knowledgeRepository.get('PAY-10');
  const entry = record.entries[first];
  assert.equal(record.revision, 1);
  assert.equal(entry.status, 'retained');
  assert.equal(entry.lesson, 'Use idempotency keys on every retry attempt.');
  assert.equal(entry.retainedBy.accountId, 'user-1');
  assert.equal(entry.retainedBy.displayName, 'Riley');
  assert.equal(entry.signOff.confirmed, true);
  assert.equal(entry.verification.proofs[0].ref, '9001');
  assert.equal(entry.verification.proofs[0].title, 'retry-test-report.html');
  assert.equal(entry.verification.note, 'Replayed 50 times.');
  assert.equal(record.history.length, 1);

  // Retrying the same request does not duplicate history or bump revision.
  const again = await h.callKnowledge({
    operation: 'retain',
    actionId: first,
    lesson: 'Use idempotency keys on every retry attempt.',
    signOff: true,
    revision: 1
  });
  assert.equal(again.success, true);
  assert.equal(again.alreadyRetained, true);
  assert.equal(again.revision, 1);
  assert.equal((await h.knowledgeRepository.get('PAY-10')).history.length, 1);

  // A stale revision is rejected.
  const stale = await h.callKnowledge({ operation: 'retain', actionId: second, signOff: true, revision: 0 });
  assert.equal(stale.error.code, 'CONFLICT');
  assert.equal(stale.revision, 1);

  const secondRetained = await h.callKnowledge({ operation: 'retain', actionId: second, signOff: true, revision: 1 });
  assert.equal(secondRetained.success, true);
  assert.equal(secondRetained.revision, 2);

  // Verify the stored record passes integrity checks still.
  const stored = await h.knowledgeRepository.get('PAY-10');
  assert.equal(Object.keys(stored.entries).length, 2);
});


test('Withdraw needs a reason, checks the revision and keeps the audit entry', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];
  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });

  assert.equal((await h.callKnowledge({ operation: 'withdraw', actionId, reason: 'x', revision: 0 })).error.code, 'REASON_REQUIRED');
  assert.equal((await h.callKnowledge({ operation: 'withdraw', actionId, reason: 'Wrong build tested', revision: 0 })).error.code, 'NOTHING_TO_WITHDRAW');

  await h.callKnowledge({ operation: 'retain', actionId, lesson: 'Try idempotency keys.', signOff: true, revision: 0 });
  assert.equal((await h.callKnowledge({ operation: 'withdraw', actionId, reason: 'Superseded', revision: 0 })).error.code, 'CONFLICT');

  const withdrawn = await h.callKnowledge({ operation: 'withdraw', actionId, reason: 'Superseded by a newer verification.', revision: 1 });
  assert.equal(withdrawn.success, true);
  assert.equal(withdrawn.revision, 2);
  const record = await h.knowledgeRepository.get('PAY-10');
  assert.equal(record.entries[actionId].status, 'withdrawn');
  assert.equal(record.entries[actionId].withdrawn.reason, 'Superseded by a newer verification.');
  assert.equal(record.entries[actionId].withdrawn.by.accountId, 'user-1');
  assert.equal(record.history.at(-1).event, 'withdrawn');

  const repeated = await h.callKnowledge({ operation: 'withdraw', actionId, reason: 'Superseded again.', revision: 2 });
  assert.equal(repeated.success, true);
  assert.equal(repeated.alreadyWithdrawn, true);
  assert.equal(repeated.revision, 2);
});


test('Sign-off succeeds when Forge KVS returns keys in a different order, and migrates legacy records', async () => {

  const h = await setup({ tracked: 2 });
  const [first, second] = h.actions;
  await h.call({ operation: 'verify', actionId: first, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  await h.call({ operation: 'verify', actionId: second, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 1 });

  // Store a legacy S3 record (old insertion-order checksum, no checksumVersion)
  // the way Forge KVS returns it: with object keys reordered.
  const issueKey = 'PAY-10';
  const legacy = {
    module: 'S3',
    schemaVersion: 1,
    issueKey,
    entries: {},
    history: [],
    createdAt: '2026-12-12T09:00:00.000Z',
    updatedAt: '2026-12-12T09:00:00.000Z',
    revision: 1,
    expiresAt: '2027-12-12T09:00:00.000Z'
  };
  legacy.checksum = legacyChecksum(legacy);
  h.storage.values.set(h.knowledgeRepository.recordKey(issueKey), reorderKeysDeep(legacy));

  // The loader reads the legacy record instead of reporting STORAGE_UNAVAILABLE.
  const state = await h.workflowLoader('PAY-10');
  assert.equal(state.S3.storageAvailable, true);
  assert.equal(state.S3.record.revision, 1);

  const retained = await h.callKnowledge({
    operation: 'retain',
    actionId: first,
    lesson: 'Keep retries idempotent.',
    signOff: true,
    revision: 1
  });
  assert.equal(retained.success, true, JSON.stringify(retained.error));
  assert.equal(retained.revision, 2);

  const stored = await h.knowledgeRepository.get(issueKey);
  assert.equal(stored.checksumVersion, 2);
  assert.equal(stored.entries[first].lesson, 'Keep retries idempotent.');

  // Re-save and reload through a KVS that reorders keys: still valid.
  const reordered = reorderKeysDeep(stored);
  h.storage.values.set(h.knowledgeRepository.recordKey(issueKey), reordered);
  assert.equal((await h.knowledgeRepository.get(issueKey)).revision, 2);

  const analysis = await h.analysis();
  assert.equal(analysis.modules.S3.summary.counts.retained, 1);
  assert.equal(analysis.modules.S3.summary.counts.verified, 2);

  // Simulate the legacy record again and repeat the exact same retain:
  // the idempotent path still upgrades it to checksum version 2.
  const again = {
    module: 'S3',
    schemaVersion: 1,
    issueKey,
    entries: stored.entries,
    history: stored.history,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    revision: 2,
    expiresAt: stored.expiresAt
  };
  again.checksum = legacyChecksum(again);
  h.storage.values.set(h.knowledgeRepository.recordKey(issueKey), reorderKeysDeep(again));

  const repeated = await h.callKnowledge({
    operation: 'retain',
    actionId: first,
    lesson: 'Keep retries idempotent.',
    signOff: true,
    revision: 2
  });
  assert.equal(repeated.success, true, JSON.stringify(repeated.error));
  assert.equal(repeated.alreadyRetained, true);
  assert.equal((await h.knowledgeRepository.get(issueKey)).checksumVersion, 2);

  // Retain the second outcome too: persistent record with both entries.
  const secondRetained = await h.callKnowledge({
    operation: 'retain',
    actionId: second,
    signOff: true,
    revision: repeated.revision
  });
  assert.equal(secondRetained.success, true, JSON.stringify(secondRetained.error));
  const finalRecord = await h.knowledgeRepository.get(issueKey);
  assert.equal(Object.keys(finalRecord.entries).length, 2);
  assert.equal(finalRecord.checksumVersion, 2);
});


test('Storage problems change nothing and never expose internal errors', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];
  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });

  h.knowledgeRepository.save = async () => { throw new Error('secret storage detail'); };
  const failed = await h.callKnowledge({ operation: 'retain', actionId, signOff: true, revision: 0 });
  assert.equal(failed.success, false);
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.doesNotMatch(failed.error.message, /secret/);

  const originalGet = h.knowledgeRepository.get.bind(h.knowledgeRepository);
  h.knowledgeRepository.get = async () => { throw new Error('kvs down'); };
  const unavailable = await h.callKnowledge({ operation: 'retain', actionId, signOff: true, revision: 0 });
  assert.equal(unavailable.success, false);
  assert.equal(unavailable.error.code, 'STORAGE_UNAVAILABLE');
  h.knowledgeRepository.get = originalGet;

  await h.planRepository.remove('PAY-10');
  assert.equal((await h.callKnowledge({ operation: 'retain', actionId, signOff: true, revision: 0 })).error.code, 'NO_APPROVED_PLAN');
});


// ---------------------------------------------------------------------
// Release response
// ---------------------------------------------------------------------

test('The release response carries S3 knowledge and the retain permission', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];
  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  await h.callKnowledge({ operation: 'retain', actionId, lesson: 'Keep retries idempotent.', signOff: true, revision: 0 });

  const snapshot = persistedSnapshot();
  const stored = { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot };
  const snapshotRepository = {
    async getLatest() { return stored; },
    async get() { return stored; }
  };
  const incidentMemoryHandler = async () => ({ success: true, result: (await h.analysis()).modules.M2 });

  const handle = createReleaseConfidenceRequestHandler({
    snapshotRepository,
    incidentMemoryHandler,
    retainedOutcomesProvider: h.retainedOutcomesProvider,
    loadWorkflow: h.workflowLoader,
    logger: QUIET
  });

  const response = await handle({ payload: {}, context: CONTEXT });
  assert.equal(response.success, true, JSON.stringify(response.error));
  assert.equal(response.knowledge.module, 'S3');
  assert.equal(validateModuleResult(response.knowledge).valid, true);
  assert.equal(response.knowledge.summary.counts.retained, 1);
  assert.equal(response.mitigationAccess.canRetain, true);
  assert.equal(response.verification.module, 'S2');
});


// ---------------------------------------------------------------------
// M2 and M4 ingestion
// ---------------------------------------------------------------------

test('Retained verified outcomes surface in a later M2 analysis with provenance and inform M4', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];

  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  const retained = await h.callKnowledge({
    operation: 'retain',
    actionId,
    lesson: 'Use idempotency keys on every retry attempt.',
    signOff: true,
    revision: 0
  });
  assert.equal(retained.success, true);

  const futureSnapshot = snapshotForAnotherIssue('PAY-20');
  const snapshotRepository = {
    async getLatest() { return { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: futureSnapshot }; },
    async get(accountId, issueKey, id) {
      return id === TEST_SNAPSHOT_ID
        ? { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: futureSnapshot }
        : null;
    }
  };

  const handleM2 = createIncidentMemoryRequestHandler({
    snapshotRepository,
    retainedOutcomesProvider: h.retainedOutcomesProvider,
    logger: QUIET
  });

  const futureContext = { accountId: 'user-1', extension: { issue: { key: 'PAY-20' } } };

  const response = await handleM2({ payload: { snapshotId: TEST_SNAPSHOT_ID }, context: futureContext });
  assert.equal(response.success, true, JSON.stringify(response.error));
  assert.equal(validateModuleResult(response.result).valid, true);

  const m2 = response.result;
  assert.ok(m2.data.verifiedOutcomes.length >= 1);
  const match = m2.data.verifiedOutcomes[0];
  assert.equal(match.sourceIssueKey, 'PAY-10');
  assert.equal(match.actionTitle, h.items[0].title);
  assert.equal(match.lesson, 'Use idempotency keys on every retry attempt.');
  assert.equal(match.provenance.module, 'S3');
  assert.equal(match.provenance.sourceIssueKey, 'PAY-10');
  assert.equal(match.provenance.verification.proofCount, 1);
  assert.match(match.evidenceRef, /^S3:evidence:outcome:/);
  assert.ok(m2.findings.some(finding => finding.id === 'M2:verified-outcomes' && finding.category === 'verified-outcome'));
  assert.ok(m2.evidence.some(entry => entry.id === match.evidenceRef && entry.type === 'VERIFIED_OUTCOME'));
  assert.ok(m2.limitations.some(item => /Retained verified outcomes come from ChangeLens Knowledge Retention/.test(item)));
  assert.equal(response.retainedOutcomes.checked, true);

  // M4 uses the retained outcome as a concrete reuse action and strategy.
  const m4Analysis = runAnalysis(futureSnapshot, {
    modules: ['M4'],
    precomputed: { M2: m2 }
  });
  const m4 = m4Analysis.modules.M4;
  assert.equal(validateModuleResult(m4).valid, true);
  assert.ok(m4.data.verifiedOutcomes.length >= 1);
  assert.ok(m4.data.actions.some(action => action.basis === 'verified-outcome' && /verified outcome/i.test(action.title)));
  assert.ok(m4.data.actions.every(action => Array.isArray(action.mitigates)));

  // If the user cannot open the source change, the retained outcome is
  // hidden and M2 reports the permission-filtered gap instead.
  h.jira.state.issues['PAY-10'].hidden = true;
  const hidden = await handleM2({ payload: { snapshotId: TEST_SNAPSHOT_ID }, context: futureContext });
  assert.equal(hidden.success, true);
  assert.equal(hidden.result.data.verifiedOutcomes.length, 0);
  assert.ok(hidden.result.limitations.some(item => /come from changes you cannot open/.test(item)));
});


test('M4 offers a verified-outcome strategy when no Jira historical fix covers the mechanism', () => {

  const actionId = 'M4:action:reuse-verified-outcome:abc';

  const actions = [{
    id: actionId,
    type: 'fix-reuse',
    title: 'Reuse the verified outcome from PAY-10',
    basis: 'verified-outcome',
    mechanisms: ['timeout'],
    status: 'proposed'
  }];

  const m2 = {
    data: {
      verifiedOutcomes: [{
        id: 'S3:outcome:abc',
        sourceIssueKey: 'PAY-10',
        actionTitle: 'Timeout handling test',
        lesson: 'Use bounded timeouts.',
        mechanisms: ['timeout'],
        sharedMechanisms: ['timeout'],
        relevanceScore: 0.8,
        relevanceTier: 'strong',
        evidenceRef: 'S3:evidence:outcome:abc'
      }],
      resolutionStrategy: { mode: 'generate', references: [], uncoveredMechanisms: ['timeout'] }
    }
  };

  const comparison = compareStrategies({
    m2,
    actions,
    historical: { targetMechanisms: ['timeout'], fixes: [] },
    change: { key: 'PAY-20' }
  });

  const strategy = comparison.strategies.find(item => item.id === 'verified-outcomes');
  assert.ok(strategy && strategy.available);
  assert.ok(strategy.mechanismPlan.some(item => item.approach === 'reuse' && item.reference === 'PAY-10'));
  assert.ok(strategy.actionIds.includes(actionId));
});


// ---------------------------------------------------------------------
// Rovo, manifest and prompt
// ---------------------------------------------------------------------

test('Rovo reads retained knowledge in plain words without internal IDs and cannot retain', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];
  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  await h.callKnowledge({ operation: 'retain', actionId, lesson: 'Keep retries idempotent.', signOff: true, revision: 0 });

  const analysis = await h.analysis();
  const view = serializeKnowledgeForRovo({
    knowledge: analysis.modules.S3,
    mitigation: analysis.modules.S1
  });

  assert.equal(view.active, true);
  assert.match(view.progress, /1 of 1 verified outcomes retained/);
  assert.equal(view.verifiedOutcomes.length, 1);
  assert.equal(view.verifiedOutcomes[0].retention, 'Retained after sign-off');
  assert.equal(view.verifiedOutcomes[0].lesson, 'Keep retries idempotent.');
  assert.match(view.howToRetain, /Rovo cannot retain or withdraw/);
  const text = JSON.stringify(view);
  assert.equal(/M4:action:/.test(text), false);
  assert.equal(/S3:outcome:/.test(text), false);
  assert.equal(/S3:evidence:/.test(text), false);

  assert.equal(serializeKnowledgeForRovo({ knowledge: null, mitigation: null }).active, false);

  const action = createGetRetainedKnowledgeAction({
    authorizationService: rovoAuthorization(),
    snapshotRepository: {
      async getLatest() {
        return { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: persistedSnapshot() };
      }
    },
    contextDiscoveryService: {},
    requestHandler: async () => ({
      success: true,
      remediation: analysis.modules.M4,
      mitigation: analysis.modules.S1,
      verification: analysis.modules.S2,
      knowledge: analysis.modules.S3
    }),
    logger: QUIET
  });

  const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';
  const context = { principal: { accountId: 'user-1' }, installation: { contexts: [{ cloudId: CLOUD_ID }] } };
  const result = await action(
    { issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } },
    context
  );
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.module, 'S3');
  assert.equal(result.knowledge.active, true);
  assert.equal((await action({ issueKey: 'bad' }, context)).success, false);
  assert.equal((await action({ issueKey: 'PAY-10' }, {})).success, false);
});


test('Manifest and prompt register the read-only S3 action and its boundary', () => {

  const manifest = strip(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
  const index = strip(readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'));
  const prompt = strip(readFileSync(new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url), 'utf8'));

  assert.match(manifest, /key: rovo-know-handler\n\s+handler: index\.getRetainedKnowledgeForRovo/);
  assert.match(manifest, /key: get-retained-knowledge\n\s+name: Get retained knowledge\n\s+function: rovo-know-handler\n\s+actionVerb: GET/);
  assert.match(manifest, /- get-retained-knowledge\n/);
  const description = manifest.match(/key: get-retained-knowledge[\s\S]*?description: >\n([\s\S]*?)\n\s+inputs:/)[1].replace(/\s+/g, ' ').trim();
  assert.ok(description.length <= 255, `${description.length}`);
  assert.ok('rovo-know-handler'.length <= 20);
  assert.match(index, /registerKnowledgeResolvers\(resolver\)/);
  assert.match(index, /getRetainedKnowledgeForRovo/);

  assert.match(prompt, /Action: get-retained-knowledge/);
  assert.match(prompt, /You cannot retain or withdraw retained\s+knowledge/);
  assert.match(prompt, /S3 Knowledge Retention\n\s+\(get-retained-knowledge/);
  assert.match(prompt, /Only claim M3\s+execution when analyze-governance succeeds/);
  assert.doesNotMatch(prompt, /S3 Knowledge\s+Retention are not yet available/);
});


// ---------------------------------------------------------------------
// Panel selectors
// ---------------------------------------------------------------------

test('Panel: knowledge model, grouping, form validation and overlay', async () => {

  assert.equal(selectKnowledge({ status: 'loading' }, { status: 'loading' }).status, 'loading');
  assert.equal(selectKnowledge({ status: 'ready', result: null }, { status: 'ready', result: null }).status, 'inactive');

  const h = await setup({ tracked: 2 });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  await h.callKnowledge({ operation: 'retain', actionId: h.actions[0], lesson: 'Keep retries idempotent.', signOff: true, revision: 0 });
  await h.call({ operation: 'verify', actionId: h.actions[1], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 1 });

  const analysis = await h.analysis();
  const mitigation = { status: 'ready', result: analysis.modules.S1, access: { canVerify: true, canRetain: true, canApprove: true } };
  const knowledge = { status: 'ready', result: analysis.modules.S3 };

  const model = selectKnowledge(knowledge, mitigation);
  assert.equal(model.status, 'active');
  assert.equal(model.verified, 2);
  assert.equal(model.retainedCount, 1);
  assert.equal(model.awaiting, 1);
  assert.equal(model.retained.length, 1);
  assert.equal(model.pending.length, 1);
  assert.equal(model.retained[0].retainedLine.includes('Riley'), true);
  assert.equal(model.pending[0].stateLabel, 'Verified · waiting for sign-off');
  assert.ok(model.chips.some(chip => chip.id === 'awaiting'));
  assert.match(describeKnowledge(knowledge, mitigation), /1 of 2 retained/);
  assert.ok(selectKnowledgeOverlay(analysis.modules.S3).annotations.length > 0);

  const draft = emptyRetentionDraft();
  assert.equal(validateRetentionDraft(draft).length, 1);
  const ready = { ...draft, signOff: true, lesson: '  Keep it simple.  ' };
  assert.deepEqual(validateRetentionDraft(ready), []);
  const payload = retentionPayload(ready, model.pending[0], 4);
  assert.deepEqual(payload, { actionId: model.pending[0].actionId, lesson: 'Keep it simple.', signOff: true, revision: 4 });
  assert.deepEqual(withdrawPayload(' Not needed ', 'a', 2), { operation: 'withdraw', actionId: 'a', reason: 'Not needed', revision: 2 });
  assert.equal(operationMessage({ success: true, message: 'ok' }), 'ok');
  assert.equal(operationMessage({ success: false, error: { message: 'no' } }), 'no');
  assert.equal(proofLine({ hidden: true }), 'A proof you cannot open');
  assert.equal(proofLine({ deleted: true, kindLabel: 'Attachment', title: 'a.pdf' }), 'Attachment: a.pdf (removed since verification)');
});
