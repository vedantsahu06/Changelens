/**
 * S1 — Mitigation Management: plan model, storage, M4 tracking, the S1
 * analyzer, orchestration and consistency with M4 and M5.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { runAnalysis } from '../src/orchestrator/analysis.orchestrator.js';
import { validateModuleResult } from '../src/shared/contracts/module-result.js';
import { getModuleDependencies } from '../src/shared/contracts/module-registry.js';

import {
  PlanError,
  buildApprovedPlan,
  amendPlan,
  updatePlanItem,
  attachWork,
  detachWork,
  validateDueDate,
  appendHistory
} from '../src/modules/mitigation-management/services/plan-model.service.js';

import { MitigationPlanRepository } from '../src/modules/mitigation-management/repositories/plan.repository.js';
import { createMitigationWorkflowLoader } from '../src/modules/mitigation-management/services/workflow-loader.service.js';
import { analyzeMitigationManagement } from '../src/modules/mitigation-management/index.js';
import { applyPlanTracking, removeTrackedWorkRisks } from '../src/modules/remediation/services/plan-tracking.service.js';

import { TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';

import { NOW, baseAnalysis, memoryStorage, workflowFor } from './helpers/s1-fixture.mjs';



function approved(m4, edits = {}) {
  return { ...buildApprovedPlan({ m4, issueKey: 'PAY-10', edits, actor: 'approver-1', now: NOW }), revision: 1 };
}

function track(record, actionId, key, id = key.replace(/\D/g, '')) {
  return attachWork(record, { actionId, work: { issueKey: key, issueId: id, mode: 'created', kind: 'subtask' }, actor: 'approver-1', now: NOW });
}


// ---------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------

test('S1 depends on M4 and is a workflow module', () => {
  assert.deepEqual(getModuleDependencies('S1'), ['M4']);
});


test('Without an approved plan S1 is not executed and asks for approval', () => {
  const analysis = baseAnalysis();
  assert.equal(analysis.modules.S1.status, 'not_executed');
  assert.equal(analysis.modules.S1.limitations[0].code, 'PREREQUISITES_REQUIRED');
  assert.equal(analysis.modules.M5.summary.mitigationPlan.approved, false);
  assert.match(analysis.modules.M5.summary.mitigationPlan.message, /approve/i);
});


// ---------------------------------------------------------------------
// Plan model
// ---------------------------------------------------------------------

test('Approval copies every open M4 action with its risks, criteria and suggested owner', () => {
  const m4 = baseAnalysis().modules.M4;
  const record = approved(m4);
  const open = m4.data.actions.filter(action => action.status !== 'done');

  assert.equal(record.items.length, open.length);
  assert.deepEqual(record.items.map(item => item.actionId), open.map(action => action.id));
  assert.equal(record.source.m4PlanId, m4.data.mitigationPlan.id);
  assert.match(record.planId, /^S1:plan:[0-9a-f]{16}$/);
  assert.equal(record.history[0].event, 'approved');

  for (const item of record.items) {
    assert.equal(item.decision, 'planned');
    assert.ok(item.completionCriteria, item.actionId);
    assert.equal(item.work, null);
  }

  const withRisks = record.items.find(item => item.riskIds.length > 0);
  assert.ok(withRisks.riskTitles.length > 0);
});


test('Dropping an action needs a reason, and a reason records the decision', () => {
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;

  assert.throws(
    () => buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: { [first]: { include: false } }, actor: 'a', now: NOW }),
    error => error instanceof PlanError && error.code === 'DROP_REASON_REQUIRED'
  );

  const record = buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: { [first]: { include: false, dropReason: '  Covered by platform  ' } }, actor: 'a', now: NOW });
  const item = record.items.find(entry => entry.actionId === first);
  assert.equal(item.decision, 'dropped');
  assert.equal(item.dropReason, 'Covered by platform');
  assert.ok(record.history.some(entry => entry.event === 'dropped' && entry.actionId === first));
});


test('Approval refuses edits for actions that are no longer proposed, and an empty plan', () => {
  const m4 = baseAnalysis().modules.M4;

  assert.throws(
    () => buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: { 'M4:action:ghost': { dueDate: '2026-12-20' } }, actor: 'a', now: NOW }),
    error => error.code === 'PLAN_CHANGED'
  );

  const dropAll = Object.fromEntries(m4.data.actions.map(action => [action.id, { include: false, dropReason: 'no' }]));
  assert.throws(
    () => buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: dropAll, actor: 'a', now: NOW }),
    error => error.code === 'NOTHING_PLANNED'
  );

  const done = { ...m4, data: { ...m4.data, actions: m4.data.actions.map(action => ({ ...action, status: 'done' })) } };
  assert.throws(
    () => buildApprovedPlan({ m4: done, issueKey: 'PAY-10', actor: 'a', now: NOW }),
    error => error.code === 'NOTHING_TO_APPROVE'
  );
});


test('Owner, due date and definition of done are validated', () => {
  assert.equal(validateDueDate('2026-12-31'), '2026-12-31');
  assert.equal(validateDueDate(''), null);
  for (const bad of ['2026-02-30', '31/12/2026', '2026-13-01', 20261231]) {
    assert.throws(() => validateDueDate(bad), error => error.code === 'INVALID_DUE_DATE', String(bad));
  }

  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;

  assert.throws(
    () => buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: { [first]: { owner: { accountId: 'bad id!' } } }, actor: 'a', now: NOW }),
    error => error.code === 'INVALID_OWNER'
  );

  assert.throws(
    () => buildApprovedPlan({ m4, issueKey: 'PAY-10', edits: { [first]: { completionCriteria: '   ' } }, actor: 'a', now: NOW }),
    error => error.code === 'INVALID_INPUT'
  );

  const record = buildApprovedPlan({
    m4,
    issueKey: 'PAY-10',
    edits: { [first]: { owner: { accountId: '5b10:abc-1', displayName: 'Dana' }, dueDate: '2026-12-18', completionCriteria: 'Test passes in CI' } },
    actor: 'a',
    now: NOW
  });
  const item = record.items[0];
  assert.deepEqual(item.owner, { accountId: '5b10:abc-1', displayName: 'Dana' });
  assert.equal(item.dueDate, '2026-12-18');
  assert.equal(item.completionCriteria, 'Test passes in CI');
});


test('Item updates record history; tracked actions cannot be dropped', () => {
  const m4 = baseAnalysis().modules.M4;
  let record = approved(m4);
  const id = record.items[0].actionId;

  record = updatePlanItem(record, { actionId: id, changes: { owner: { accountId: 'acc-1', displayName: 'Lee' }, dueDate: '2026-12-15' }, actor: 'b', now: NOW });
  const events = record.history.map(entry => entry.event);
  assert.ok(events.includes('owner-changed'));
  assert.ok(events.includes('due-date-changed'));

  assert.throws(() => updatePlanItem(record, { actionId: id, changes: { secret: 1 }, actor: 'b', now: NOW }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => updatePlanItem(record, { actionId: 'nope', changes: { dueDate: null }, actor: 'b', now: NOW }), error => error.code === 'ACTION_NOT_IN_PLAN');

  record = track(record, id, 'PAY-50');
  assert.throws(
    () => updatePlanItem(record, { actionId: id, changes: { decision: 'dropped', dropReason: 'x' }, actor: 'b', now: NOW }),
    error => error.code === 'ACTION_TRACKED'
  );

  assert.throws(() => track(record, id, 'PAY-51'), error => error.code === 'ACTION_TRACKED');

  record = detachWork(record, { actionId: id, actor: 'b', now: NOW });
  assert.equal(record.items[0].work, null);
  assert.equal(record.history.at(-1).event, 'unlinked');
  assert.throws(() => detachWork(record, { actionId: id, actor: 'b', now: NOW }), error => error.code === 'ACTION_NOT_TRACKED');
});


test('A dropped action cannot be tracked until it is restored', () => {
  const m4 = baseAnalysis().modules.M4;
  let record = approved(m4);
  const id = record.items[1].actionId;
  record = updatePlanItem(record, { actionId: id, changes: { decision: 'dropped', dropReason: 'Out of scope' }, actor: 'b', now: NOW });
  assert.throws(() => track(record, id, 'PAY-60'), error => error.code === 'ACTION_DROPPED');
  record = updatePlanItem(record, { actionId: id, changes: { decision: 'planned' }, actor: 'b', now: NOW });
  assert.equal(record.items[1].dropReason, null);
  assert.ok(track(record, id, 'PAY-60').items[1].work);
});


test('History keeps the approval entry when it is trimmed', () => {
  const record = { history: [{ event: 'approved', at: 'x' }] };
  const many = Array.from({ length: 100 }, (_, index) => ({ event: 'owner-changed', at: String(index) }));
  const history = appendHistory(record, many);
  assert.equal(history.length, 60);
  assert.equal(history[0].event, 'approved');
  assert.equal(history.at(-1).at, '99');
});


test('Amending adds only actions M4 still proposes', () => {
  const m4 = baseAnalysis().modules.M4;
  const keep = m4.data.actions.slice(0, 3);
  const partial = { ...m4, data: { ...m4.data, actions: keep } };
  let record = approved(partial);

  const added = m4.data.actions[5].id;
  record = amendPlan(record, { m4, actionIds: [added, keep[0].id], actor: 'c', now: NOW });
  assert.equal(record.items.length, 4);
  assert.equal(record.items.at(-1).origin, 'amendment');

  assert.throws(() => amendPlan(record, { m4, actionIds: ['M4:action:ghost'], actor: 'c', now: NOW }), error => error.code === 'PLAN_CHANGED');
  assert.throws(() => amendPlan(record, { m4, actionIds: [], actor: 'c', now: NOW }), error => error.code === 'INVALID_INPUT');
});


// ---------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------

test('Plan storage is per issue, rejects stale revisions and isolates issues', async () => {
  const storage = memoryStorage();
  const repository = new MitigationPlanRepository({ storage });

  const first = await repository.save('PAY-10', { issueKey: 'PAY-10', items: [] }, 0);
  assert.equal(first.saved, true);
  assert.equal(first.record.revision, 1);

  const stale = await repository.save('PAY-10', { issueKey: 'PAY-10', items: [1] }, 0);
  assert.equal(stale.saved, false);
  assert.equal(stale.current.revision, 1);

  assert.equal(await repository.get('PAY-11'), null);
  assert.ok([...storage.values.keys()].every(key => !key.includes('PAY-10')), 'keys are hashed');

  await repository.remove('PAY-10');
  assert.equal(await repository.get('PAY-10'), null);
});


test('Concurrent plan saves from the same revision cannot both commit', async () => {
  const storage = memoryStorage();
  const repository = new MitigationPlanRepository({ storage });

  const [first, second] = await Promise.all([
    repository.save('PAY-10', { issueKey: 'PAY-10', items: ['a'] }, 0),
    repository.save('PAY-10', { issueKey: 'PAY-10', items: ['b'] }, 0)
  ]);

  const saved = [first, second].filter(result => result.saved);
  assert.equal(saved.length, 1, 'exactly one concurrent writer wins');

  const conflict = [first, second].find(result => !result.saved);
  assert.equal(conflict.current.revision, 1);

  const finalRecord = await repository.get('PAY-10');
  assert.equal(finalRecord.revision, 1);
  assert.deepEqual(finalRecord.items, saved[0].record.items);
});


test('The work lock admits one request and expires', async () => {
  let clock = 1000;
  const repository = new MitigationPlanRepository({ storage: memoryStorage(), now: () => clock, lockTtlMs: 500 });

  const token = await repository.acquireLock('PAY-10');
  assert.ok(token);
  assert.equal(await repository.acquireLock('PAY-10'), null);
  assert.ok(await repository.acquireLock('PAY-11'), 'other issues are independent');

  clock += 600;
  const second = await repository.acquireLock('PAY-10');
  assert.ok(second, 'an abandoned lock expires');

  await repository.releaseLock('PAY-10', token);
  assert.equal(await repository.acquireLock('PAY-10'), null, 'an old token cannot release the new lock');

  await repository.releaseLock('PAY-10', second);
  assert.ok(await repository.acquireLock('PAY-10'));
});


test('Work lock acquisition is atomic across concurrent callers', async () => {
  const inner = memoryStorage();
  const lockSets = [];

  const storage = {
    async get(key) { return inner.get(key); },
    async delete(key) { return inner.delete(key); },
    async set(key, value, options = {}) {
      if (key.startsWith('mitigation:lock:')) lockSets.push(options);
      return inner.set(key, value, options);
    }
  };

  const repository = new MitigationPlanRepository({ storage });

  const results = await Promise.all([
    repository.acquireLock('PAY-10'),
    repository.acquireLock('PAY-10')
  ]);

  const tokens = results.filter(Boolean);
  assert.equal(tokens.length, 1, 'exactly one concurrent caller acquires the lock');
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(lockSets.length, 2);
  assert.ok(lockSets.every(options => options.keyPolicy === 'FAIL_IF_EXISTS'),
    'acquisition uses atomic create-if-absent semantics');
  assert.ok(lockSets.every(options => options.ttl?.unit === 'SECONDS' && options.ttl.value >= 1));

  assert.equal(await repository.releaseLock('PAY-10', tokens[0]), true);
  assert.ok(await repository.acquireLock('PAY-10'));
});


test('Expired lock reclamation is atomic and old tokens cannot release the new lock', async () => {
  let clock = 1000;
  const repository = new MitigationPlanRepository({ storage: memoryStorage(), now: () => clock, lockTtlMs: 500 });

  const oldToken = await repository.acquireLock('PAY-10');
  assert.ok(oldToken);

  clock += 600;

  const results = await Promise.all([
    repository.acquireLock('PAY-10'),
    repository.acquireLock('PAY-10')
  ]);

  const freshTokens = results.filter(Boolean);
  assert.equal(freshTokens.length, 1, 'only one caller reclaims an expired lock');
  const newToken = freshTokens[0];

  assert.equal(await repository.releaseLock('PAY-10', oldToken), false);
  assert.equal(await repository.acquireLock('PAY-10'), null, 'old token did not clear the new lock');

  assert.equal(await repository.releaseLock('PAY-10', 'not-the-owner'), false);
  assert.equal(await repository.releaseLock('PAY-10', null), false);
  assert.equal(await repository.releaseLock('PAY-10', newToken), true);
  assert.ok(await repository.acquireLock('PAY-10'));
});


test('Malformed or stale lock records are reclaimed safely', async () => {
  const storage = memoryStorage();
  let clock = 1000;
  const repository = new MitigationPlanRepository({ storage, now: () => clock, lockTtlMs: 500 });

  await storage.set(repository.lockKey('PAY-10'), { token: 'legacy-lock' });

  const token = await repository.acquireLock('PAY-10');
  assert.ok(token, 'a malformed stale record does not block work forever');
  assert.equal(await repository.releaseLock('PAY-10', token), true);
});


// ---------------------------------------------------------------------
// M4 applies the tracked work
// ---------------------------------------------------------------------

test('M4 counts done work, keeps a not-started task open and ignores invisible work', () => {
  const actions = [
    { id: 'a', status: 'proposed', trackedBy: [] },
    { id: 'b', status: 'proposed', trackedBy: [] },
    { id: 'c', status: 'proposed', trackedBy: [] },
    { id: 'd', status: 'proposed', trackedBy: [] },
    { id: 'e', status: 'proposed' }
  ];
  const tracking = {
    trackedKeys: ['P-1', 'P-2', 'P-3', 'P-4'],
    actions: {
      a: { decision: 'planned', issueKey: 'P-1', workStatus: 'done' },
      b: { decision: 'planned', issueKey: 'P-2', workStatus: 'todo' },
      c: { decision: 'planned', issueKey: 'P-3', workStatus: 'unavailable' },
      d: { decision: 'dropped', issueKey: null, workStatus: null },
      e: { decision: 'planned', issueKey: 'P-4', workStatus: 'in-progress' }
    }
  };

  const [a, b, c, d, e] = applyPlanTracking(actions, tracking);

  assert.equal(a.status, 'done');
  assert.equal(a.trackedBy[0].key, 'P-1');
  assert.equal(b.status, 'proposed', 'a created task alone does not reduce the risk');
  assert.equal(b.trackedBy[0].status, 'To do');
  assert.equal(c.status, 'proposed', 'unreadable work is never counted');
  assert.deepEqual(c.trackedBy, []);
  assert.equal(d.status, 'proposed', 'dropping does not resolve');
  assert.equal(d.plan.decision, 'dropped');
  assert.equal(e.status, 'in-progress');

  assert.equal(applyPlanTracking(actions, null), actions);
});


test('Jira work created for the plan never becomes a new M4 risk', () => {
  const risks = [{ id: 'r1', issueKey: 'PAY-77' }, { id: 'r2', issueKey: 'PAY-5' }, { id: 'r3' }];
  assert.deepEqual(removeTrackedWorkRisks(risks, { trackedKeys: ['PAY-77'] }).map(risk => risk.id), ['r2', 'r3']);
  assert.equal(removeTrackedWorkRisks(risks, null), risks);
});


// ---------------------------------------------------------------------
// S1 analyzer and cross-module consistency
// ---------------------------------------------------------------------

test('Done Jira work flows into M4 coverage, S1 progress and a higher M5 score', () => {
  const before = baseAnalysis();
  let record = approved(before.modules.M4);
  const mustDo = record.items.filter(item => item.priority === 'P1' && item.phase === 'before-release');

  for (const [index, item] of mustDo.entries()) record = track(record, item.actionId, `PAY-${100 + index}`);

  const live = Object.fromEntries(mustDo.map(item => [item.actionId, 'done']));
  const after = baseAnalysis(workflowFor(record, live));

  const s1 = after.modules.S1;
  assert.equal(validateModuleResult(s1).valid, true);
  assert.ok(['completed', 'partial'].includes(s1.status));
  assert.equal(s1.summary.counts.done, mustDo.length);
  assert.equal(s1.summary.counts.mustDoOpen, 0);
  assert.equal(s1.summary.stage, 'in-progress');

  // M4 sees the same work as done.
  for (const item of mustDo) {
    assert.equal(after.modules.M4.data.actions.find(action => action.id === item.actionId).status, 'done');
  }

  // M5: no open must-do left, so nothing blocks on the plan any more,
  // and the score went up. M5 reports S1's progress.
  assert.equal(after.modules.M5.summary.mustDoBeforeRelease, 0);
  assert.ok(after.modules.M5.summary.readinessScore > before.modules.M5.summary.readinessScore);
  assert.equal(after.modules.M5.summary.mitigationPlan.approved, true);
  assert.equal(after.modules.M5.summary.mitigationPlan.done, s1.summary.counts.progressDone);
  assert.equal(after.modules.M5.data.decisionRecord.mitigationPlanId, record.planId);

  // The verification queue lists exactly the done work.
  assert.deepEqual(s1.data.verificationQueue.map(entry => entry.actionId).sort(), mustDo.map(item => item.actionId).sort());
});


test('A created but unstarted task changes nothing in M4 or M5', () => {
  const before = baseAnalysis();
  let record = approved(before.modules.M4);
  const first = record.items[0];
  record = track(record, first.actionId, 'PAY-200');

  const after = baseAnalysis(workflowFor(record, { [first.actionId]: 'todo' }));
  assert.equal(after.modules.M5.summary.readinessScore, before.modules.M5.summary.readinessScore);
  assert.equal(after.modules.M5.summary.verdict, before.modules.M5.summary.verdict);
  assert.equal(after.modules.S1.data.items[0].status, 'todo');
});


test('Unreadable Jira work is reported and never counted as done', () => {
  let record = approved(baseAnalysis().modules.M4);
  const first = record.items[0];
  record = track(record, first.actionId, 'PAY-300');

  const s1 = baseAnalysis(workflowFor(record, { [first.actionId]: 'missing' })).modules.S1;
  assert.equal(s1.data.items[0].status, 'unavailable');
  assert.equal(s1.summary.counts.done, 0);
  assert.ok(s1.findings.some(finding => finding.id === 'S1:work-unavailable'));
});


test('Overdue, untracked must-do and unowned work are findings', () => {
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;
  const record = approved(m4, { [first]: { dueDate: '2026-12-01' } });

  const s1 = baseAnalysis(workflowFor(record, {}, '2026-12-12T00:00:00Z')).modules.S1;
  const ids = s1.findings.map(finding => finding.id);

  assert.ok(ids.includes(`S1:overdue:${first}`));
  assert.ok(ids.includes('S1:untracked-must-do'));
  assert.equal(s1.summary.counts.overdue, 1);
  assert.equal(s1.summary.stage, 'approved');
  assert.equal(s1.data.items[0].overdue, true);

  // Not overdue on the due date itself.
  const sameDay = baseAnalysis(workflowFor(record, {}, '2026-12-01T23:00:00Z')).modules.S1;
  assert.equal(sameDay.summary.counts.overdue, 0);
});


test('Risks whose actions were all dropped are accepted, not resolved', () => {
  const m4 = baseAnalysis().modules.M4;
  const risk = m4.data.risks.find(entry => (entry.actionIds || []).length === 1);
  assert.ok(risk, 'fixture has a risk with one action');
  const record = approved(m4, { [risk.actionIds[0]]: { include: false, dropReason: 'Accepted by the team lead' } });

  const analysis = baseAnalysis(workflowFor(record));
  const coverage = analysis.modules.S1.data.riskCoverage.find(entry => entry.riskId === risk.id);
  assert.equal(coverage.coverage, 'accepted');
  assert.ok(analysis.modules.S1.findings.some(finding => finding.id === `S1:accepted:${risk.id}`));

  // M5 still counts the risk as open.
  const condition = analysis.modules.M5.data.conditions.find(entry => entry.riskId === risk.id);
  assert.notEqual(condition.gate, 'passed');
});


test('Drift: new actions since approval and approved actions no longer needed', () => {
  const m4 = baseAnalysis().modules.M4;
  const reduced = { ...m4, data: { ...m4.data, actions: m4.data.actions.slice(0, 4) } };
  let record = approved(reduced);

  // An action M4 no longer proposes (its risk went away).
  record = { ...record, items: [...record.items, { ...record.items[0], actionId: 'M4:action:resolve-blocker:PAY-1', title: 'Resolve PAY-1' }] };

  const s1 = baseAnalysis(workflowFor(record)).modules.S1;
  assert.equal(s1.data.drift.newActions.length, m4.data.actions.filter(action => action.status !== 'done').length - 4);
  assert.deepEqual(s1.data.drift.noLongerNeeded.map(item => item.actionId), ['M4:action:resolve-blocker:PAY-1']);
  assert.ok(s1.findings.some(finding => finding.id === 'S1:drift:new-actions'));
  assert.ok(s1.findings.some(finding => finding.id === 'S1:drift:no-longer-needed'));

  // Untouched actions that are no longer needed do not hold progress back.
  assert.equal(s1.summary.counts.progressTotal, 4);
});


test('All planned work done: awaiting verification, never "verified"', () => {
  const m4 = baseAnalysis().modules.M4;
  const small = { ...m4, data: { ...m4.data, actions: m4.data.actions.slice(0, 2) } };
  let record = approved(small);
  record = track(record, record.items[0].actionId, 'PAY-401');
  record = track(record, record.items[1].actionId, 'PAY-402');

  const s1 = baseAnalysis(workflowFor(record, { [record.items[0].actionId]: 'done', [record.items[1].actionId]: 'done' })).modules.S1;
  assert.equal(s1.summary.stage, 'awaiting-verification');
  assert.equal(s1.summary.counts.progressPercent, 100);
  assert.ok(s1.findings.some(finding => finding.id === 'S1:awaiting-verification'));
  assert.ok(s1.limitations.some(item => item.code === 'COMPLETION_IS_NOT_VERIFICATION'));
  assert.ok(s1.data.verificationQueue.every(entry => entry.verification === 'pending'));
});


test('The S1 graph overlay labels risky entities by mitigation status', () => {
  let record = approved(baseAnalysis().modules.M4);
  const s1 = baseAnalysis(workflowFor(record)).modules.S1;
  const annotations = s1.graphOverlay.annotations;

  assert.ok(annotations.length > 0);
  for (const annotation of annotations) {
    assert.ok(['critical', 'high', 'medium', 'low', 'unknown'].includes(annotation.tone));
    assert.ok(annotation.label);
    assert.ok(s1.graphOverlay.highlightedNodeIds.includes(annotation.nodeId));
  }
  assert.ok(annotations.some(annotation => annotation.kind === 'mitigation-plan-status'));
  assert.ok(annotations.filter(annotation => annotation.kind === 'mitigation-status').every(annotation => /Not tracked/.test(annotation.label)));
});


test('S1 without a usable M4 result is not executed', () => {
  const record = approved(baseAnalysis().modules.M4);
  const result = analyzeMitigationManagement({ snapshotId: TEST_SNAPSHOT_ID, dependencies: {}, workflow: workflowFor(record) });
  assert.equal(result.status, 'not_executed');
  assert.equal(result.limitations[0].code, 'DEPENDENCY_UNAVAILABLE');
});


// ---------------------------------------------------------------------
// Workflow loader
// ---------------------------------------------------------------------

test('The workflow loader reads the plan, live work and permissions, and never fails', async () => {
  const storage = memoryStorage();
  const repository = new MitigationPlanRepository({ storage });
  let record = approved(baseAnalysis().modules.M4);
  record = track(record, record.items[0].actionId, 'PAY-500', '10500');
  record = track(record, record.items[1].actionId, 'PAY-501', '10501');
  await repository.save('PAY-10', record, 0);

  const jiraClient = {
    async fetchWork(refs) {
      assert.deepEqual(refs, ['10500', '10501']);
      const entry = { id: '10500', key: 'PAY-500', workStatus: 'done', status: 'Done' };
      return { issues: new Map([['10500', entry], ['PAY-500', entry]]), missing: ['10501'] };
    },
    async getPermissions() { return { browse: true, edit: true, create: true, assign: false, link: true }; }
  };

  const load = createMitigationWorkflowLoader({ planRepository: repository, jiraClient, now: () => NOW, logger: { warn() {} } });
  const state = await load('PAY-10');

  assert.equal(state.S1.tracking.actions[record.items[0].actionId].workStatus, 'done');
  assert.equal(state.S1.tracking.actions[record.items[1].actionId].workStatus, 'unavailable');
  assert.equal(state.S1.work[record.items[1].actionId].visible, false);
  assert.deepEqual(state.access, { canApprove: true, canCreate: true, canAssign: false, canLink: true, checked: true });

  const failing = createMitigationWorkflowLoader({
    planRepository: repository,
    jiraClient: { async fetchWork() { throw new Error('down'); }, async getPermissions() { throw new Error('down'); } },
    logger: { warn() {} }
  });
  const degraded = await failing('PAY-10');
  assert.equal(degraded.access.checked, false);
  assert.equal(degraded.S1.warnings[0].code, 'WORK_STATUS_UNAVAILABLE');
  assert.ok(Object.values(degraded.S1.tracking.actions).every(entry => entry.workStatus !== 'done'));

  const empty = await load('PAY-99');
  assert.equal(empty.S1, null);
});
