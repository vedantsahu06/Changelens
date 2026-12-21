/**
 * S3 — Knowledge Retention: model, repository, permission-aware loader,
 * analyzer contract, S2-verified-only gate and shared outcome ranking.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  KnowledgeRetentionRepository
} from '../src/modules/knowledge-retention/repositories/knowledge-retention.repository.js';
import {
  KnowledgeRetentionError,
  applyRetain,
  applyWithdraw,
  buildRetainedEntry,
  emptyRecord,
  knowledgeOutcomeId
} from '../src/modules/knowledge-retention/services/knowledge-model.service.js';
import {
  createRetainedOutcomesLoader
} from '../src/modules/knowledge-retention/services/retained-outcomes.service.js';
import {
  createKnowledgeWorkflowLoader
} from '../src/modules/knowledge-retention/services/workflow-loader.service.js';
import {
  analyzeKnowledgeRetention
} from '../src/modules/knowledge-retention/services/knowledge-retention.service.js';
import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';
import {
  runAnalysis
} from '../src/orchestrator/analysis.orchestrator.js';
import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';

import { setup, QUIET } from './helpers/s3-fixture.mjs';
import { memoryStorage, persistedSnapshot } from './helpers/s1-fixture.mjs';


const PROOF = [{ kind: 'attachment', ref: '9001' }];


const VERIFIED_ITEM = {
  actionId: 'M4:action:test:retry',
  title: 'Retry policy test',
  description: 'Prove retries are idempotent under timeouts.',
  riskIds: ['M4:risk:recurring:retry'],
  riskTitles: ['Recurring retry failure'],
  riskSeverity: 'high',
  completionCriteria: 'The retry test passes under load.',
  expectedEvidence: 'Passing test report.',
  owner: { accountId: 'dev-7', displayName: 'Dev' },
  work: { issueKey: 'PAY-700', issueId: '700' }
};

const VERIFIED_ATTEMPT = {
  id: 'attempt-1',
  outcome: 'verified',
  workKey: 'PAY-700',
  planId: 'plan-1',
  criteriaFingerprint: 'abc123',
  criteria: 'The retry test passes under load.',
  proofs: [{ kind: 'attachment', ref: '9001', issueKey: 'PAY-700', title: 'retry-test-report.html' }],
  note: 'Replayed 50 times.',
  by: { accountId: 'user-1', displayName: 'Riley' },
  selfVerified: false,
  at: '2026-12-12T09:00:00.000Z'
};


function seedEntry(overrides = {}) {

  const issueKey = overrides.issueKey || 'OPS-9';
  const nowIso = overrides.retainedAt || '2026-12-11T09:00:00.000Z';
  const actionId = overrides.actionId || 'M4:action:test:retry';

  const entry = {
    id: knowledgeOutcomeId(issueKey, actionId),
    sourceIssueKey: issueKey,
    sourceIssueSummary: overrides.sourceIssueSummary || 'Payment retry incident fix',
    actionId,
    actionTitle: overrides.actionTitle || 'Retry policy test',
    actionType: 'test',
    actionPhase: 'before-release',
    actionPriority: 'P1',
    mustDo: true,
    riskIds: ['M4:risk:recurring:retry'],
    riskTitles: ['Recurring retry failure'],
    riskSeverity: 'high',
    completionCriteria: overrides.completionCriteria || 'The retry test passes under load.',
    expectedEvidence: 'Passing test report.',
    owner: { accountId: 'dev-7', displayName: 'Dev' },
    work: { issueKey: 'PAY-800', summary: 'Retry work' },
    verification: {
      attemptId: 'attempt-9',
      outcome: 'verified',
      at: '2026-12-10T09:00:00.000Z',
      by: { accountId: 'user-2', displayName: 'Sam' },
      selfVerified: false,
      note: null,
      criteriaFingerprint: 'zzz',
      workKey: 'PAY-800',
      workResolution: 'Done',
      proofs: [{ kind: 'jira', ref: 'QA-9', title: 'Regression run' }]
    },
    mitigation: { planId: 'plan-9', owner: null },
    mechanisms: overrides.mechanisms || ['retry', 'duplicate-processing'],
    technologies: ['http-api'],
    lesson: overrides.lesson || 'Use idempotency keys on every retry attempt.',
    signOff: {
      confirmed: true,
      by: { accountId: 'user-2', displayName: 'Sam' },
      at: nowIso
    },
    retainedAt: nowIso,
    retainedBy: { accountId: 'user-2', displayName: 'Sam' },
    status: 'retained',
    withdrawn: null,
    updatedAt: nowIso
  };

  return entry;

}


/**
 * Simulates Forge KVS not preserving JavaScript object insertion order:
 * every stored object is returned with its keys reversed/moved.
 */
export function reorderKeysDeep(value) {

  if (Array.isArray(value)) return value.map(reorderKeysDeep);

  if (value && typeof value === 'object') {
    const sorted = Object.keys(value).sort().reverse();
    const next = {};
    for (const key of sorted) next[key] = reorderKeysDeep(value[key]);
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


async function seedOutcome(repository, overrides = {}) {

  const entry = seedEntry(overrides);

  const issueKey = entry.sourceIssueKey;

  const nowIso = entry.retainedAt;

  const current = await repository.get(issueKey).catch(() => null);

  const base = current || emptyRecord(issueKey, nowIso);

  const result = applyRetain(base, entry, {
    actor: { accountId: 'user-2', displayName: 'Sam' },
    nowIso
  });

  const saved = await repository.save(issueKey, result.record, current?.revision ?? 0);

  return saved.record;

}


function snapshotForAnotherIssue(issueKey = 'PAY-20') {

  const base = createSnapshot();

  return {
    ...base,
    issueKey,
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


// ---------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------

test('Model: only verified attempts build retained entries; proof content is not copied', () => {

  const entry = buildRetainedEntry({
    issueKey: 'PAY-10',
    issueSummary: 'Payment retry change',
    item: VERIFIED_ITEM,
    derived: { state: 'verified', attempt: VERIFIED_ATTEMPT },
    attempt: VERIFIED_ATTEMPT,
    lesson: '  Keep retries idempotent.  ',
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso: '2026-12-12T10:00:00.000Z'
  });

  assert.equal(entry.id, knowledgeOutcomeId('PAY-10', VERIFIED_ITEM.actionId));
  assert.equal(entry.actionTitle, VERIFIED_ITEM.title);
  assert.equal(entry.lesson, 'Keep retries idempotent.');
  assert.equal(entry.signOff.confirmed, true);
  assert.equal(entry.signOff.by.accountId, 'user-1');
  assert.equal(entry.status, 'retained');
  assert.equal(entry.verification.attemptId, 'attempt-1');
  assert.equal(entry.verification.proofs[0].ref, '9001');
  assert.equal(entry.verification.proofs[0].title, 'retry-test-report.html');
  assert.ok(entry.mechanisms.includes('retry'));
  assert.ok(entry.mechanisms.includes('duplicate-processing'));
  assert.equal(entry.retainedAt, '2026-12-12T10:00:00.000Z');
});


test('Model: retain is idempotent, updates on a new attempt, and withdraw keeps the audit trail', () => {

  const actor = { accountId: 'user-1', displayName: 'Riley' };
  const nowIso = '2026-12-12T10:00:00.000Z';
  const base = emptyRecord('PAY-10', nowIso);

  const entry = buildRetainedEntry({
    issueKey: 'PAY-10',
    item: VERIFIED_ITEM,
    derived: { state: 'verified', attempt: VERIFIED_ATTEMPT },
    attempt: VERIFIED_ATTEMPT,
    lesson: 'Lesson one',
    actor,
    nowIso
  });

  const first = applyRetain(base, entry, { actor, nowIso });
  assert.equal(first.changed, true);
  assert.equal(first.record.entries[entry.actionId].status, 'retained');
  assert.equal(first.record.history.length, 1);

  const repeated = applyRetain(first.record, entry, { actor, nowIso });
  assert.equal(repeated.changed, false);
  assert.equal(repeated.alreadyRetained, true);
  assert.equal(repeated.record.history.length, 1);

  const updated = applyRetain(first.record, { ...entry, lesson: 'Lesson two' }, { actor, nowIso });
  assert.equal(updated.changed, true);
  assert.equal(updated.record.entries[entry.actionId].lesson, 'Lesson two');
  assert.equal(updated.record.history.at(-1).event, 'updated');
  assert.equal(updated.record.entries[entry.actionId].createdAt, nowIso);

  const withdrawn = applyWithdraw(updated.record, {
    actionId: entry.actionId,
    reason: 'Superseded by a newer verification.',
    actor,
    nowIso: '2026-12-12T11:00:00.000Z'
  });
  assert.equal(withdrawn.changed, true);
  assert.equal(withdrawn.record.entries[entry.actionId].status, 'withdrawn');
  assert.equal(withdrawn.record.entries[entry.actionId].withdrawn.reason, 'Superseded by a newer verification.');
  assert.equal(withdrawn.record.history.at(-1).event, 'withdrawn');
  const again = applyWithdraw(withdrawn.record, {
    actionId: entry.actionId,
    reason: 'Again',
    actor,
    nowIso: '2026-12-12T12:00:00.000Z'
  });
  assert.equal(again.changed, false);
  assert.equal(again.alreadyWithdrawn, true);

  assert.throws(
    () => applyWithdraw(base, { actionId: 'nope', reason: 'x y z', actor, nowIso }),
    error => error instanceof KnowledgeRetentionError && error.code === 'NOTHING_TO_WITHDRAW'
  );
});


// ---------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------

test('Repository: revisions, checksums, expiry and index', async () => {

  const storage = memoryStorage();
  const repository = new KnowledgeRetentionRepository({ storage });
  const issueKey = 'PAY-10';
  const nowIso = '2026-12-12T10:00:00.000Z';
  const entry = seedEntry({ issueKey, retainedAt: nowIso });

  const base = applyRetain(emptyRecord(issueKey, nowIso), entry, {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  });

  const saved = await repository.save(issueKey, base.record, 0);
  assert.equal(saved.saved, true);
  assert.equal(saved.record.revision, 1);
  assert.ok(saved.record.expiresAt);

  const stale = await repository.save(issueKey, base.record, 0);
  assert.equal(stale.saved, false);
  assert.equal(stale.current.revision, 1);

  const loaded = await repository.get(issueKey);
  assert.equal(loaded.entries[entry.actionId].actionTitle, 'Retry policy test');

  const listed = await repository.listActiveRecords();
  assert.deepEqual(listed.map(record => record.issueKey), [issueKey]);

  // Tampered record fails integrity verification.
  const key = repository.recordKey(issueKey);
  const stored = storage.values.get(key);
  storage.values.set(key, { ...stored, entries: { ...stored.entries, [entry.actionId]: { ...stored.entries[entry.actionId], lesson: 'tampered' } } });
  await assert.rejects(repository.get(issueKey), /integrity verification failed/);

  // Expired records read as null.
  storage.values.set(key, { ...stored, expiresAt: '2020-01-01T00:00:00.000Z' });
  assert.equal(await repository.get(issueKey), null);

  // Corrupted records are skipped when listing, never trusted.
  storage.values.set(key, { ...stored, checksum: 'bad' });
  assert.deepEqual(await repository.listActiveRecords(), []);
});


test('Repository: concurrent saves from the same revision cannot both commit', async () => {
  const repository = new KnowledgeRetentionRepository({ storage: memoryStorage() });
  const issueKey = 'PAY-10';
  const nowIso = '2026-12-12T10:00:00.000Z';
  const first = applyRetain(emptyRecord(issueKey, nowIso), seedEntry({ issueKey, retainedAt: nowIso }), {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  }).record;
  const second = applyRetain(emptyRecord(issueKey, nowIso), seedEntry({
    issueKey,
    actionId: 'M4:action:test:timeout',
    retainedAt: nowIso
  }), {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  }).record;

  const results = await Promise.all([
    repository.save(issueKey, first, 0),
    repository.save(issueKey, second, 0)
  ]);

  const saved = results.filter(result => result.saved);
  assert.equal(saved.length, 1, 'exactly one concurrent writer wins');
  assert.equal(results.find(result => !result.saved).current.revision, 1);

  const loaded = await repository.get(issueKey);
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.entries, saved[0].record.entries);
});


test('Repository: canonical checksums survive KVS reordering object keys', async () => {

  const inner = memoryStorage();

  // KVS that reorders every object's keys on save and on read.
  const storage = {
    values: inner.values,
    async get(key) {
      const value = await inner.get(key);
      return value === undefined ? undefined : reorderKeysDeep(value);
    },
    async set(key, value) {
      await inner.set(key, reorderKeysDeep(value));
    }
  };

  const repository = new KnowledgeRetentionRepository({ storage });
  const issueKey = 'PAY-10';
  const nowIso = '2026-12-12T10:00:00.000Z';
  const first = seedEntry({ issueKey, retainedAt: nowIso });
  const second = seedEntry({ issueKey, actionId: 'M4:action:test:timeout', retainedAt: nowIso });

  const base = applyRetain(emptyRecord(issueKey, nowIso), first, {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  });

  const saved = await repository.save(issueKey, base.record, 0);
  assert.equal(saved.saved, true);
  assert.equal(saved.record.checksumVersion, 2);

  const loaded = await repository.get(issueKey);
  assert.ok(loaded);
  assert.equal(loaded.entries[first.actionId].actionTitle, 'Retry policy test');

  // A second sign-off updates and re-saves the record; it still verifies.
  const updatedRecord = applyRetain(loaded, second, {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  });
  const savedAgain = await repository.save(issueKey, updatedRecord.record, 1);
  assert.equal(savedAgain.saved, true);
  assert.equal(savedAgain.record.revision, 2);

  const reloaded = await repository.get(issueKey);
  assert.equal(Object.keys(reloaded.entries).length, 2);
});


test('Repository: legacy insertion-order records are accepted safely and migrated on save', async () => {

  const inner = memoryStorage();
  const storage = {
    values: inner.values,
    async get(key) {
      const value = await inner.get(key);
      return value === undefined ? undefined : reorderKeysDeep(value);
    },
    async set(key, value) {
      await inner.set(key, reorderKeysDeep(value));
    }
  };

  const repository = new KnowledgeRetentionRepository({ storage });
  const issueKey = 'PAY-10';
  const nowIso = '2026-12-12T10:00:00.000Z';
  const entry = seedEntry({ issueKey, retainedAt: nowIso });

  const base = applyRetain(emptyRecord(issueKey, nowIso), entry, {
    actor: { accountId: 'user-1', displayName: 'Riley' },
    nowIso
  }).record;

  // Simulates a record written by the previous checksum scheme.
  const legacy = {
    ...base,
    module: 'S3',
    schemaVersion: 1,
    issueKey,
    revision: 1,
    expiresAt: '2027-12-12T10:00:00.000Z'
  };
  delete legacy.checksumVersion;
  legacy.checksum = legacyChecksum(legacy);

  await inner.set(repository.recordKey(issueKey), reorderKeysDeep(legacy));

  // Read accepts the legacy record because its scope and entry shape are valid.
  const loaded = await repository.get(issueKey);
  assert.equal(loaded.revision, 1);
  assert.equal(loaded.checksumVersion, undefined);

  // Saving upgrades the checksum to version 2 and future reads verify normally.
  const saved = await repository.save(issueKey, loaded, 1);
  assert.equal(saved.saved, true);
  assert.equal(saved.record.checksumVersion, 2);
  assert.equal(saved.record.revision, 2);
  assert.equal((await repository.get(issueKey)).entries[entry.actionId].lesson, entry.lesson);

  // A structurally invalid legacy record is still rejected.
  const broken = { ...legacy, entries: { [entry.actionId]: { ...entry, sourceIssueKey: 'OTHER-1' } } };
  broken.checksum = legacyChecksum(broken);
  await inner.set(repository.recordKey(issueKey), reorderKeysDeep(broken));
  await assert.rejects(repository.get(issueKey), /integrity verification failed/);
});


// ---------------------------------------------------------------------
// Loader: permission-aware shared outcomes
// ---------------------------------------------------------------------

test('Loader filters retained outcomes by Jira access as the current user', async () => {

  const h = await setup({ tracked: 1 });

  await seedOutcome(h.knowledgeRepository, { issueKey: 'OPS-9' });

  h.jira.state.issues['OPS-9'] = { id: '909', key: 'OPS-9', summary: 'Earlier retry fix', status: 'Done', workStatus: 'done' };

  const visible = await h.retainedOutcomesLoader({ currentIssueKey: 'PAY-10' });
  assert.equal(visible.outcomes.length, 1);
  assert.equal(visible.outcomes[0].sourceIssueKey, 'OPS-9');
  assert.equal(visible.hiddenCount, 0);

  h.jira.state.issues['OPS-9'].hidden = true;
  const hidden = await h.retainedOutcomesLoader({ currentIssueKey: 'PAY-10' });
  assert.equal(hidden.outcomes.length, 0);
  assert.equal(hidden.hiddenCount, 1);

  // Jira access check failure hides shared outcomes (fail closed).
  const original = h.jira.fetchWork;
  h.jira.fetchWork = async () => { throw new Error('jira down'); };
  const failed = await h.retainedOutcomesLoader({ currentIssueKey: 'PAY-10' });
  assert.equal(failed.outcomes.length, 0);
  assert.equal(failed.accessCheckAvailable, false);
  assert.ok(failed.warnings.some(item => item.code === 'KNOWLEDGE_ACCESS_CHECK_UNAVAILABLE'));
  h.jira.fetchWork = original;
});


test('Loader wraps S2 without an approved plan and reports storage problems safely', async () => {

  const loader = createKnowledgeWorkflowLoader({
    loadVerification: async () => ({ S1: null, S2: null, access: { canApprove: true }, warnings: [] }),
    loadRetained: async () => { throw new Error('not called'); },
    logger: QUIET
  });
  const state = await loader('PAY-10');
  assert.equal(state.S3, null);
  assert.equal(state.S1, null);

  const h = await setup({ tracked: 1 });
  h.knowledgeRepository.get = async () => { throw new Error('kvs down'); };
  const loaded = await h.workflowLoader('PAY-10');
  assert.equal(loaded.S3.storageAvailable, false);
  assert.equal(loaded.S3.record, null);
  assert.ok(loaded.S3.warnings.some(item => item.code === 'KNOWLEDGE_STORAGE_UNAVAILABLE'));
  const analysis = await h.analysis();
  assert.equal(analysis.modules.S3.status, 'partial');
  assert.ok(analysis.modules.S3.limitations.some(item => item.code === 'KNOWLEDGE_STORAGE_UNAVAILABLE'));
});


// ---------------------------------------------------------------------
// Analyzer and orchestrator contract
// ---------------------------------------------------------------------

test('S3 is a workflow module that does not run without workflow.S3 and is contract-valid', async () => {

  const plain = runAnalysis(persistedSnapshot(), { modules: ['S3'] });
  assert.equal(plain.modules.S3.status, 'not_executed');
  assert.match(plain.modules.S3.limitations[0].message, /APPROVED|VERIFIED_OUTCOMES|prerequisites/i);

  const h = await setup({ tracked: 2 });
  await h.call({ operation: 'verify', actionId: h.actions[0], outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });

  const analysis = await h.analysis();
  const result = analysis.modules.S3;
  assert.equal(validateModuleResult(result).valid, true);
  assert.equal(result.module, 'S3');
  assert.equal(result.snapshotId, TEST_SNAPSHOT_ID);
  assert.equal(result.status !== 'failed' && result.status !== 'not_executed', true);
  assert.equal(result.summary.stage, 'ready-to-retain');
  assert.equal(result.summary.counts.verified, 1);
  assert.equal(result.summary.counts.retained, 0);
  assert.equal(result.data.items.length, 1);
  const item = result.data.items[0];
  assert.equal(item.retentionState, 'awaiting-retention');
  assert.ok(item.verification.attemptId);
  assert.equal(item.verification.proofs.length, 1);
  assert.ok(result.findings.some(finding => finding.id === 'S3:ready-to-retain'));
  assert.ok(result.evidence.some(entry => entry.kind === 'knowledge-outcome' && entry.retentionState === 'awaiting-retention'));
  assert.ok(result.graphOverlay.annotations.some(annotation => annotation.kind === 'knowledge-plan-status'));
  const graphNodes = new Set((persistedSnapshot().graph?.nodes || []).map(node => node.id));
  for (const nodeId of result.graphOverlay.highlightedNodeIds) assert.ok(graphNodes.has(nodeId));
  assert.ok(result.limitations.some(entry => entry.code === 'RETENTION_IS_REVIEWED_KNOWLEDGE'));
});


test('S3 flags retained outcomes as needing review when the verification changes', async () => {

  const h = await setup({ tracked: 1 });
  const actionId = h.actions[0];

  await h.call({ operation: 'verify', actionId, outcome: 'verified', criteriaConfirmed: true, proofs: PROOF, revision: 0 });
  const retained = await h.callKnowledge({ operation: 'retain', actionId, lesson: 'Keep retries idempotent.', signOff: true, revision: 0 });
  assert.equal(retained.success, true, JSON.stringify(retained.error));

  let analysis = await h.analysis();
  assert.equal(analysis.modules.S3.summary.stage, 'retained');
  assert.equal(analysis.modules.S3.summary.counts.retained, 1);
  assert.ok(analysis.modules.S3.graphOverlay.annotations.some(annotation => annotation.kind === 'knowledge-retention-status' && annotation.tone === 'passed'));

  await h.call({ operation: 'revoke', actionId, reason: 'Wrong build tested', revision: 1 });
  analysis = await h.analysis();
  assert.equal(analysis.modules.S3.summary.stage, 'needs-review');
  assert.equal(analysis.modules.S3.summary.counts.needsReview, 1);
  assert.ok(analysis.modules.S3.findings.some(finding => finding.category === 'knowledge-needs-review'));
  assert.equal(analysis.modules.S3.data.needsReview[0].actionId, actionId);
});


test('S3 lists retained outcomes from earlier changes with provenance and permission filtering', async () => {

  const h = await setup({ tracked: 1 });

  await seedOutcome(h.knowledgeRepository, {
    issueKey: 'OPS-9',
    actionTitle: 'Idempotency regression test',
    lesson: 'Use idempotency keys on every retry attempt.',
    mechanisms: ['retry', 'duplicate-processing']
  });

  h.jira.state.issues['OPS-9'] = { id: '909', key: 'OPS-9', summary: 'Earlier payment retry fix', status: 'Done', workStatus: 'done' };

  const snapshot = createSnapshot();
  snapshot.graph.nodes.push({ id: 'issue:OPS-9', type: 'issue', label: 'OPS-9', data: {}, sources: ['test'] });

  const analysis = await h.analysis({
    ...snapshot,
    persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID }
  });

  const s3 = analysis.modules.S3;
  assert.equal(s3.data.outcomes.length, 1);
  const outcome = s3.data.outcomes[0];
  assert.equal(outcome.sourceIssueKey, 'OPS-9');
  assert.equal(outcome.relevance.relevant, true);
  assert.ok(outcome.relevance.sharedMechanisms.includes('retry'));
  assert.equal(outcome.lesson, 'Use idempotency keys on every retry attempt.');
  assert.equal(outcome.verifiedLine, undefined);
  assert.equal(JSON.stringify(outcome).includes('QA-9'), false, 'proof title is not exposed for another change');
  assert.ok(s3.graphOverlay.annotations.some(annotation => annotation.kind === 'retained-knowledge' && annotation.nodeId === 'issue:OPS-9'));
  assert.ok(s3.findings.some(finding => finding.category === 'knowledge-reuse'));
  assert.ok(s3.evidence.some(entry => entry.kind === 'retained-outcome' && entry.provenance.sourceIssueKey === 'OPS-9'));
  assert.ok(s3.data.connections.some(connection => connection.sourceIssueKey === 'OPS-9' && connection.inContextGraph));

  h.jira.state.issues['OPS-9'].hidden = true;
  const hidden = await h.analysis({
    ...snapshot,
    persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID }
  });
  assert.equal(hidden.modules.S3.data.outcomes.length, 0);
  assert.ok(hidden.modules.S3.limitations.some(item => item.code === 'KNOWLEDGE_ACCESS_FILTERED'));
});


test('S3 keeps unverified actions out of retention', () => {

  const snapshot = persistedSnapshot();

  // An unverified action in S2 is not in dependencies.S2.data.items as verified.
  const s2 = {
    module: 'S2',
    status: 'completed',
    snapshotId: TEST_SNAPSHOT_ID,
    summary: { counts: { total: 1, verified: 0 } },
    data: { items: [{ actionId: 'a', title: 'Retry test', state: 'ready', current: null }], risks: [] }
  };
  const result = analyzeKnowledgeRetention({
    snapshot,
    snapshotId: TEST_SNAPSHOT_ID,
    dependencies: { S2: s2 },
    workflow: { S3: { record: null, outcomes: [], hiddenCount: 0, storageAvailable: true, warnings: [] } }
  });
  assert.equal(result.summary.counts.verified, 0);
  assert.equal(result.summary.stage, 'waiting-for-verified-outcomes');
  assert.equal(result.data.items.length, 0);
});
