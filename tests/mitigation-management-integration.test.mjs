/**
 * S1 — Mitigation Management: request handler (approve, edit, create Jira
 * work idempotently, link, withdraw), Jira client, release handler
 * integration, Rovo actions and serializer, manifest and prompt, and the
 * panel selectors.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { MitigationPlanRepository } from '../src/modules/mitigation-management/repositories/plan.repository.js';
import { createMitigationRequestHandler } from '../src/modules/mitigation-management/services/mitigation-request.service.js';
import { JiraWorkClient, idempotencyLabel, buildWorkDescription, workStatusOf } from '../src/modules/mitigation-management/services/jira-work.service.js';
import { createMitigationWorkflowLoader } from '../src/modules/mitigation-management/services/workflow-loader.service.js';
import { createReleaseConfidenceRequestHandler } from '../src/modules/release-confidence/services/release-confidence-request.service.js';
import { serializeMitigationForRovo } from '../src/rovo/services/mitigation-serializer.service.js';
import { parseActionNumbers, createTrackMitigationWorkAction, createGetMitigationPlanAction } from '../src/rovo/services/mitigation-action.service.js';
import { RovoAuthorizationService } from '../src/rovo/services/authorization.service.js';

import {
  selectMitigationTracker,
  selectReviewActions,
  initialReviewEdits,
  validateReview,
  reviewPayload,
  describeCreateResult,
  describeMitigation
} from '../static/hello-world/src/utils/mitigationSelectors.js';

import { baseAnalysis, memoryStorage, workflowFor, NOW } from './helpers/s1-fixture.mjs';
import { createSnapshot, TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';


const QUIET = { warn() {}, error() {}, log() {} };

const CONTEXT = { accountId: 'user-1', extension: { issue: { key: 'PAY-10' } } };


function fakeJira({
  permissions = { browse: true, edit: true, create: true, assign: true, link: true },
  isSubtask = false,
  existing = [],
  fail = new Set(),
  rejectOptional = false,
  requiredFields = false
} = {}) {

  const state = { created: [], links: [], counter: 700 };

  return {
    state,
    async getPermissions() { return permissions; },
    async getIssue(key) {
      if (key === 'PAY-404') {
        const { JiraWorkError } = await import('../src/modules/mitigation-management/services/jira-work.service.js');
        throw new JiraWorkError('ISSUE_NOT_FOUND', 'PAY-404 does not exist or you cannot see it.', 404);
      }
      return { id: key === 'PAY-10' ? '10010' : '20000', key, projectId: '10000', projectKey: 'PAY', isSubtask: key === 'PAY-10' ? isSubtask : false, summary: 's' };
    },
    async findExistingWork() { return existing; },
    async resolveWorkType(change) {
      if (requiredFields) {
        const { JiraWorkError } = await import('../src/modules/mitigation-management/services/jira-work.service.js');
        throw new JiraWorkError('REQUIRED_FIELDS', 'The Task create screen requires fields ChangeLens cannot fill: Team. Create the work in Jira and link it instead.');
      }
      return change.isSubtask
        ? { issueTypeId: '3', issueTypeName: 'Task', kind: 'linked-task', fields: new Set(['labels', 'assignee', 'duedate', 'priority']), priorities: [{ id: '2', name: 'High' }, { id: '3', name: 'Medium' }] }
        : { issueTypeId: '5', issueTypeName: 'Subtask', kind: 'subtask', fields: new Set(['labels', 'assignee', 'duedate', 'priority']), priorities: [{ id: '2', name: 'High' }, { id: '3', name: 'Medium' }, { id: '4', name: 'Low' }] };
    },
    async findLinkType() { return 'Relates'; },
    async createIssue(fields, properties) {
      const { JiraWorkError } = await import('../src/modules/mitigation-management/services/jira-work.service.js');
      const actionId = properties[0].value.actionId;
      if (fail.has(actionId)) throw new JiraWorkError('CREATE_FAILED', 'Field summary is invalid.', 400);
      if (rejectOptional && fields.assignee) throw new JiraWorkError('CREATE_FAILED', 'assignee: User cannot be assigned.', 400);
      const issue = { id: String(++state.counter), key: `PAY-${state.counter}` };
      state.created.push({ fields, properties, issue });
      return issue;
    },
    async linkIssues(type, changeKey, workKey) { state.links.push([type, changeKey, workKey]); return true; },
    async searchAssignableUsers() { return [{ accountId: 'acc-9', displayName: 'Sam' }]; }
  };

}


function harness(options = {}) {

  const storage = memoryStorage();

  const planRepository = new MitigationPlanRepository({ storage });

  const jira = fakeJira(options);

  let analyses = 0;

  const analyzeChange = async () => {
    analyses += 1;
    const analysis = options.analysisFor ? options.analysisFor() : baseAnalysis();
    return { success: true, remediation: analysis.modules.M4 };
  };

  const handle = createMitigationRequestHandler({ planRepository, jiraClient: jira, analyzeChange, now: () => NOW, logger: QUIET });

  const call = payload => handle({ payload, context: CONTEXT });

  return { storage, planRepository, jira, call, analyses: () => analyses };

}


async function approvePlan(h, edits = {}) {

  const m4 = baseAnalysis().modules.M4;

  const response = await h.call({ operation: 'approve', expectedPlanId: m4.data.mitigationPlan.id, edits });

  assert.equal(response.success, true, JSON.stringify(response.error));

  return { m4, response };

}


// ---------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------

test('Requests need issue context, an account and a known operation', async () => {
  const h = harness();
  const handle = createMitigationRequestHandler({ planRepository: h.planRepository, jiraClient: h.jira, analyzeChange: async () => ({}), logger: QUIET });

  assert.equal((await handle({ payload: { operation: 'approve' }, context: {} })).error.code, 'ISSUE_CONTEXT_UNAVAILABLE');
  assert.equal((await handle({ payload: { operation: 'approve' }, context: { extension: { issue: { key: 'PAY-10' } } } })).error.code, 'AUTHENTICATION_REQUIRED');
  assert.equal((await h.call({ operation: 'drop-table' })).error.code, 'INVALID_OPERATION');
});


test('Approval is permission-checked, tied to the reviewed plan and happens once', async () => {
  const readOnly = harness({ permissions: { browse: true, edit: false, create: false, assign: false, link: false } });
  assert.equal((await readOnly.call({ operation: 'approve', expectedPlanId: 'x' })).error.code, 'FORBIDDEN');

  const h = harness();
  const stale = await h.call({ operation: 'approve', expectedPlanId: 'M4:plan:old', edits: {} });
  assert.equal(stale.error.code, 'PLAN_CHANGED');
  assert.ok(stale.currentPlanId);
  assert.equal(await h.planRepository.get('PAY-10'), null, 'nothing stored');

  const { response } = await approvePlan(h);
  assert.equal(response.plan.revision, 1);
  assert.deepEqual(h.jira.state.created, [], 'approval never creates Jira work');

  const again = await approvePlan(h).catch(() => null);
  assert.equal(again, null);
  const second = await h.call({ operation: 'approve', expectedPlanId: baseAnalysis().modules.M4.data.mitigationPlan.id });
  assert.equal(second.error.code, 'PLAN_EXISTS');
});


test('Approval validation errors are reported in plain words', async () => {
  const h = harness();
  const m4 = baseAnalysis().modules.M4;
  const response = await h.call({ operation: 'approve', expectedPlanId: m4.data.mitigationPlan.id, edits: { [m4.data.actions[0].id]: { include: false } } });
  assert.equal(response.error.code, 'DROP_REASON_REQUIRED');
  assert.match(response.error.message, /does not resolve the risk/);
});


test('Create work makes subtasks with owner, due date, priority, labels and a property, once', async () => {
  const h = harness();
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0];
  await approvePlan(h, { [first.id]: { owner: { accountId: 'acc-1', displayName: 'Dana' }, dueDate: '2026-12-18' } });

  const record = await h.planRepository.get('PAY-10');
  const response = await h.call({ operation: 'create-work', actionIds: [first.id, record.items[1].actionId], revision: record.revision });

  assert.equal(response.success, true);
  assert.equal(response.created.length, 2);

  const [created] = h.jira.state.created;
  assert.deepEqual(created.fields.parent, { key: 'PAY-10' });
  assert.deepEqual(created.fields.issuetype, { id: '5' });
  assert.deepEqual(created.fields.assignee, { accountId: 'acc-1' });
  assert.equal(created.fields.duedate, '2026-12-18');
  assert.deepEqual(created.fields.priority, { id: '2' }, 'P1 maps to High');
  assert.ok(created.fields.summary.startsWith('Mitigation: '));
  assert.ok(created.fields.summary.length <= 255);
  assert.deepEqual(created.fields.labels, ['changelens-mitigation', idempotencyLabel('PAY-10', first.id)]);
  assert.deepEqual(created.properties[0].value, { changeKey: 'PAY-10', actionId: first.id, planId: record.planId });
  assert.equal(created.fields.description.type, 'doc');

  const saved = await h.planRepository.get('PAY-10');
  assert.equal(saved.items[0].work.issueKey, response.created[0].issueKey);
  assert.equal(saved.items[0].work.kind, 'subtask');

  // Pressing Create again creates nothing for already tracked actions.
  const again = await h.call({ operation: 'create-work', actionIds: [first.id], revision: saved.revision });
  assert.equal(again.success, true);
  assert.equal(again.created.length, 0);
  assert.equal(h.jira.state.created.length, 2);
});


test('A stale revision is a conflict and nothing is created', async () => {
  const h = harness();
  await approvePlan(h);
  const response = await h.call({ operation: 'create-work', revision: 0 });
  assert.equal(response.error.code, 'CONFLICT');
  assert.equal(h.jira.state.created.length, 0);
});


test('Work an interrupted run already created is reattached, not created again', async () => {
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;
  const second = m4.data.actions[1].id;
  const h = harness({
    existing: [
      { id: '9001', key: 'PAY-9001', labels: ['changelens-mitigation', idempotencyLabel('PAY-10', first)], actionId: null },
      { id: '9002', key: 'PAY-9002', labels: [], actionId: second, changeKey: 'PAY-10' },
      { id: '9003', key: 'PAY-9003', labels: [], actionId: second, changeKey: 'PAY-99' }
    ]
  });
  await approvePlan(h);
  const record = await h.planRepository.get('PAY-10');

  const response = await h.call({ operation: 'create-work', actionIds: [first, second, m4.data.actions[2].id], revision: record.revision });

  assert.deepEqual(response.reused.map(entry => entry.issueKey).sort(), ['PAY-9001', 'PAY-9002']);
  assert.equal(response.created.length, 1);
  assert.equal(h.jira.state.created.length, 1);

  const saved = await h.planRepository.get('PAY-10');
  assert.equal(saved.items.find(item => item.actionId === first).work.kind, 'recovered');
});


test('Concurrent create requests: only one runs', async () => {
  const h = harness();
  await approvePlan(h);
  const token = await h.planRepository.acquireLock('PAY-10');
  assert.ok(token);
  const record = await h.planRepository.get('PAY-10');
  const response = await h.call({ operation: 'create-work', revision: record.revision });
  assert.equal(response.error.code, 'IN_PROGRESS');
  assert.equal(h.jira.state.created.length, 0);
});


test('Two simultaneous create requests create work once and return one safe conflict', async () => {
  const h = harness();
  await approvePlan(h);
  const record = await h.planRepository.get('PAY-10');

  const responses = await Promise.all([
    h.call({ operation: 'create-work', revision: record.revision }),
    h.call({ operation: 'create-work', revision: record.revision })
  ]);

  const succeeded = responses.filter(response => response.success);
  const conflicts = responses.filter(response => response.error?.code === 'IN_PROGRESS');
  assert.equal(succeeded.length, 1);
  assert.equal(conflicts.length, 1);
  const planned = record.items.filter(item => item.decision === 'planned').length;
  assert.equal(h.jira.state.created.length, Math.min(planned, 12));
  assert.ok((await h.planRepository.acquireLock('PAY-10')) !== null, 'the lock is released after success');
});


test('A failed work type lookup releases the lock and leaves the plan unchanged', async () => {
  const h = harness();
  await approvePlan(h);
  const before = await h.planRepository.get('PAY-10');

  h.jira.resolveWorkType = async () => { throw new Error('Jira temporary failure'); };

  const response = await h.call({ operation: 'create-work', revision: before.revision });
  assert.equal(response.error.code, 'OPERATION_FAILED');
  assert.equal(h.jira.state.created.length, 0);
  assert.deepEqual(await h.planRepository.get('PAY-10'), before);
  assert.ok(await h.planRepository.acquireLock('PAY-10'), 'lock released after failure');
});


test('An expired lock is reclaimed by the next create request', async () => {
  const h = harness();
  await approvePlan(h);
  const record = await h.planRepository.get('PAY-10');

  await h.storage.set(h.planRepository.lockKey('PAY-10'), { token: 'abandoned', at: 0 });

  const response = await h.call({
    operation: 'create-work',
    actionIds: [record.items[0].actionId],
    revision: record.revision
  });

  assert.equal(response.success, true, JSON.stringify(response.error));
  assert.equal(response.created.length, 1);
  assert.ok((await h.planRepository.acquireLock('PAY-10')) !== null, 'the lock is released after recovery');
});


test('One rejected issue does not stop the others, and created work is kept', async () => {
  const m4 = baseAnalysis().modules.M4;
  const bad = m4.data.actions[1].id;
  const h = harness({ fail: new Set([bad]) });
  await approvePlan(h);
  const record = await h.planRepository.get('PAY-10');

  const response = await h.call({ operation: 'create-work', actionIds: m4.data.actions.slice(0, 3).map(action => action.id), revision: record.revision });

  assert.equal(response.success, true);
  assert.equal(response.created.length, 2);
  assert.equal(response.failed.length, 1);
  assert.equal(response.failed[0].actionId, bad);
  assert.match(describeCreateResult(response), /could not be created/);

  const saved = await h.planRepository.get('PAY-10');
  assert.equal(saved.items.filter(item => item.work).length, 2);
  assert.equal(saved.items.find(item => item.actionId === bad).work, null);
  assert.equal((await h.planRepository.acquireLock('PAY-10')) !== null, true, 'the lock was released');
});


test('An owner Jira rejects does not block the work; it is created without optional fields', async () => {
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;
  const h = harness({ rejectOptional: true });
  await approvePlan(h, { [first]: { owner: { accountId: 'acc-x', displayName: 'Former employee' } } });
  const record = await h.planRepository.get('PAY-10');

  const response = await h.call({ operation: 'create-work', actionIds: [first], revision: record.revision });

  assert.equal(response.created.length, 1);
  assert.equal(h.jira.state.created[0].fields.assignee, undefined);
  assert.ok(h.jira.state.created[0].fields.labels, 'the idempotency label is kept');
  assert.ok(response.notes.some(note => /could not be set/.test(note)));
});


test('When the change is a subtask, linked tasks are created and linked with a non-blocking type', async () => {
  const h = harness({ isSubtask: true });
  await approvePlan(h);
  const record = await h.planRepository.get('PAY-10');
  const response = await h.call({ operation: 'create-work', actionIds: [record.items[0].actionId], revision: record.revision });

  assert.equal(response.created.length, 1);
  assert.equal(h.jira.state.created[0].fields.parent, undefined);
  assert.deepEqual(h.jira.state.links[0], ['Relates', 'PAY-10', response.created[0].issueKey]);
  assert.ok(response.notes.some(note => /linked/.test(note)));
  assert.equal((await h.planRepository.get('PAY-10')).items[0].work.kind, 'linked-task');
});


test('Creating work needs create permission; required fields are explained', async () => {
  const noCreate = harness({ permissions: { browse: true, edit: true, create: false, assign: true, link: true } });
  await approvePlan(noCreate);
  assert.equal((await noCreate.call({ operation: 'create-work' })).error.code, 'FORBIDDEN');

  const required = harness({ requiredFields: true });
  await approvePlan(required);
  const response = await required.call({ operation: 'create-work' });
  assert.equal(response.error.code, 'REQUIRED_FIELDS');
  assert.match(response.error.message, /link it instead/);
});


test('Dropped actions never get Jira work; at most twelve are created per request', async () => {
  const m4 = baseAnalysis().modules.M4;
  const dropped = m4.data.actions[0].id;
  const h = harness();
  await approvePlan(h, { [dropped]: { include: false, dropReason: 'Out of scope' } });
  const record = await h.planRepository.get('PAY-10');

  const response = await h.call({ operation: 'create-work', revision: record.revision });

  const planned = record.items.filter(item => item.decision === 'planned').length;
  assert.equal(response.created.length, Math.min(planned, 12));
  assert.ok(h.jira.state.created.every(entry => entry.properties[0].value.actionId !== dropped));
  if (planned > 12) assert.ok(response.notes.some(note => /left for the next request/.test(note)));

  assert.equal((await h.call({ operation: 'create-work', actionIds: ['M4:action:ghost'] })).error.code, 'ACTION_NOT_IN_PLAN');
});


test('Linking an existing issue is validated; unlinking leaves the issue alone', async () => {
  const h = harness();
  await approvePlan(h);
  let record = await h.planRepository.get('PAY-10');
  const [first, second] = record.items;

  assert.equal((await h.call({ operation: 'link-work', actionId: first.actionId, issueKey: 'not a key', revision: record.revision })).error.code, 'INVALID_ISSUE_KEY');
  assert.equal((await h.call({ operation: 'link-work', actionId: first.actionId, issueKey: 'PAY-10', revision: record.revision })).error.code, 'INVALID_ISSUE_KEY');
  assert.equal((await h.call({ operation: 'link-work', actionId: first.actionId, issueKey: 'PAY-404', revision: record.revision })).error.code, 'ISSUE_NOT_FOUND');

  const linked = await h.call({ operation: 'link-work', actionId: first.actionId, issueKey: 'pay-55', revision: record.revision });
  assert.equal(linked.success, true);
  record = await h.planRepository.get('PAY-10');
  assert.equal(record.items[0].work.issueKey, 'PAY-55');
  assert.equal(record.items[0].work.mode, 'linked');

  assert.equal((await h.call({ operation: 'link-work', actionId: second.actionId, issueKey: 'PAY-55', revision: record.revision })).error.code, 'WORK_IN_USE');

  const unlinked = await h.call({ operation: 'unlink-work', actionId: first.actionId, revision: record.revision });
  assert.equal(unlinked.success, true);
  assert.equal((await h.planRepository.get('PAY-10')).items[0].work, null);
  assert.equal(h.jira.state.created.length, 0);
});


test('Edits, amendments and withdrawal', async () => {
  const m4 = baseAnalysis().modules.M4;
  const h = harness({ analysisFor: () => baseAnalysis() });
  const smaller = { ...m4, data: { ...m4.data, actions: m4.data.actions.slice(0, 3) } };

  // Approve a smaller plan directly in storage, then add the rest.
  const { buildApprovedPlan } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  await h.planRepository.save('PAY-10', buildApprovedPlan({ m4: smaller, issueKey: 'PAY-10', actor: 'x', now: NOW }), 0);

  let record = await h.planRepository.get('PAY-10');
  const edit = await h.call({ operation: 'update-item', actionId: record.items[0].actionId, changes: { dueDate: '2026-12-19' }, revision: record.revision });
  assert.equal(edit.success, true);

  record = await h.planRepository.get('PAY-10');
  const add = await h.call({ operation: 'add-actions', actionIds: [m4.data.actions[4].id], revision: record.revision });
  assert.equal(add.success, true);
  assert.equal((await h.planRepository.get('PAY-10')).items.length, 4);

  record = await h.planRepository.get('PAY-10');
  const withdrawn = await h.call({ operation: 'withdraw', revision: record.revision });
  assert.equal(withdrawn.success, true);
  assert.equal(await h.planRepository.get('PAY-10'), null);
  assert.equal((await h.call({ operation: 'update-item', actionId: 'x', changes: {} })).error.code, 'NO_APPROVED_PLAN');
});


test('A withdrawn plan can be approved again immediately', async () => {
  const m4 = baseAnalysis().modules.M4;
  const h = harness({ analysisFor: () => baseAnalysis() });

  const first = await h.call({
    operation: 'approve',
    expectedPlanId: m4.data.mitigationPlan.id,
    edits: {}
  });
  assert.equal(first.success, true, JSON.stringify(first.error));
  const record = await h.planRepository.get('PAY-10');
  assert.equal(record.revision, 1);

  const withdrawn = await h.call({
    operation: 'withdraw',
    revision: record.revision
  });
  assert.equal(withdrawn.success, true);
  assert.equal(await h.planRepository.get('PAY-10'), null);

  const again = await h.call({
    operation: 'approve',
    expectedPlanId: m4.data.mitigationPlan.id,
    edits: {}
  });
  assert.equal(again.success, true, JSON.stringify(again.error));
  assert.equal(again.plan.revision, 1);
  assert.equal((await h.planRepository.get('PAY-10')).revision, 1);
});


test('Permissions that cannot be checked change nothing; owners can be searched', async () => {
  const h = harness();
  h.jira.getPermissions = async () => { throw new Error('down'); };
  assert.equal((await h.call({ operation: 'approve', expectedPlanId: 'x' })).error.code, 'PERMISSIONS_UNAVAILABLE');
  const owners = await h.call({ operation: 'search-owners', query: 'sa' });
  assert.deepEqual(owners.users, [{ accountId: 'acc-9', displayName: 'Sam' }]);
});


test('Unexpected errors never leak details', async () => {
  const h = harness();
  h.planRepository.get = async () => { throw new Error('KVS internal: secret'); };
  const response = await h.call({ operation: 'update-item', actionId: 'x', changes: { dueDate: null } });
  assert.equal(response.error.code, 'OPERATION_FAILED');
  assert.doesNotMatch(response.error.message, /secret/);
});


// ---------------------------------------------------------------------
// Jira client
// ---------------------------------------------------------------------

function scripted(routes) {
  const calls = [];
  const requestJira = async (path, options) => {
    const value = path.value ?? String(path);
    calls.push({ path: value, options });
    for (const [matcher, respond] of routes) {
      if (matcher.test(value)) {
        const result = typeof respond === 'function' ? respond(value, options) : respond;
        const status = result.status ?? 200;
        return { ok: status >= 200 && status < 300, status, json: async () => result.body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { calls, client: new JiraWorkClient({ requestJira }) };
}


test('Jira client: permissions, work type and required fields', async () => {
  const { client, calls } = scripted([
    [/mypermissions/, { body: { permissions: { BROWSE_PROJECTS: { havePermission: true }, EDIT_ISSUES: { havePermission: true }, CREATE_ISSUES: { havePermission: false }, ASSIGN_ISSUES: { havePermission: true }, LINK_ISSUES: { havePermission: true } } } }],
    [/issuetypes\/5/, { body: { fields: [{ fieldId: 'summary', required: true }, { fieldId: 'labels' }, { fieldId: 'priority', allowedValues: [{ id: '2', name: 'High' }] }, { fieldId: 'customfield_1', name: 'Team', required: true, hasDefaultValue: true }] } }],
    [/issuetypes\/3/, { body: { fields: [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_9', name: 'Squad', required: true }] } }],
    [/issuetypes/, { body: { issueTypes: [{ id: '1', name: 'Epic', subtask: false, hierarchyLevel: 1 }, { id: '3', name: 'Task', subtask: false, hierarchyLevel: 0 }, { id: '5', name: 'Subtask', subtask: true, hierarchyLevel: -1 }] } }]
  ]);

  assert.deepEqual(await client.getPermissions('PAY-10'), { browse: true, edit: true, create: false, assign: true, link: true });
  assert.match(calls[0].path, /issueKey=PAY-10/);

  const type = await client.resolveWorkType({ projectId: '10000', isSubtask: false });
  assert.equal(type.kind, 'subtask');
  assert.equal(type.issueTypeId, '5');
  assert.ok(type.fields.has('labels'));
  assert.ok(!type.fields.has('assignee'));
  assert.deepEqual(type.priorities, [{ id: '2', name: 'High' }]);

  await assert.rejects(client.resolveWorkType({ projectId: '10000', isSubtask: true }), error => error.code === 'REQUIRED_FIELDS' && /Squad/.test(error.message));
});


test('Jira client: create, link, live status, recovery search and owners', async () => {
  const { client, calls } = scripted([
    [/\/rest\/api\/3\/issue\/bulkfetch/, { body: { issues: [{ id: '700', key: 'PAY-700', fields: { summary: 's', status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'a1', displayName: 'Dana' }, duedate: '2026-12-20' } }], issueErrors: [] } }],
    [/\/rest\/api\/3\/issueLink$/, { status: 201, body: {} }],
    [/\/rest\/api\/3\/issueLinkType/, { body: { issueLinkTypes: [{ name: 'Blocks' }, { name: 'Relates' }] } }],
    [/search\/jql/, { body: { issues: [{ id: '1', key: 'PAY-701', fields: { labels: ['changelens-abc'] }, properties: { 'changelens-mitigation': { actionId: 'M4:action:x', changeKey: 'PAY-10' } } }] } }],
    [/user\/assignable/, { body: [{ accountId: 'a1', displayName: 'Dana', accountType: 'atlassian', active: true }, { accountId: 'app1', displayName: 'Bot', accountType: 'app' }, { accountId: 'a2', active: false }] }],
    [/\/rest\/api\/3\/issue$/, (path, options) => (JSON.parse(options.body).fields.summary === 'bad' ? { status: 400, body: { errors: { summary: 'too long' } } } : { status: 201, body: { id: '702', key: 'PAY-702' } })]
  ]);

  assert.deepEqual(await client.createIssue({ summary: 'ok' }), { id: '702', key: 'PAY-702' });
  await assert.rejects(client.createIssue({ summary: 'bad' }), error => error.status === 400 && /too long/.test(error.message));

  assert.equal(await client.findLinkType(), 'Relates');
  assert.equal(await client.linkIssues('Relates', 'PAY-10', 'PAY-702'), true);

  const live = await client.fetchWork(['700', 'PAY-999']);
  assert.equal(live.issues.get('700').workStatus, 'done');
  assert.equal(live.issues.get('PAY-700').assignee.displayName, 'Dana');
  assert.deepEqual(live.missing, ['PAY-999']);

  const existing = await client.findExistingWork('PAY-10');
  assert.equal(existing[0].actionId, 'M4:action:x');
  assert.match(calls.find(call => /search\/jql/.test(call.path)).path, /parent/);
  assert.deepEqual(await client.findExistingWork('bad key"'), []);

  assert.deepEqual(await client.searchAssignableUsers('PAY-10', 'da'), [{ accountId: 'a1', displayName: 'Dana' }]);
});


test('Status categories map to work status; the description explains the work', () => {
  assert.equal(workStatusOf({ fields: { status: { statusCategory: { key: 'indeterminate' } } } }), 'in-progress');
  assert.equal(workStatusOf({ fields: { status: { statusCategory: { key: 'new' } } } }), 'todo');
  assert.equal(workStatusOf({}), 'todo');

  const doc = buildWorkDescription({
    changeKey: 'PAY-10',
    planId: 'S1:plan:1',
    item: { actionId: 'M4:action:a', description: 'Add a test', riskTitles: ['Duplicate charge'], steps: ['Write it'], completionCriteria: 'Test passes', expectedEvidence: 'CI link' }
  });
  const text = JSON.stringify(doc);
  for (const expected of ['PAY-10', 'Duplicate charge', 'Write it', 'Test passes', 'CI link', 'does not by itself prove']) {
    assert.ok(text.includes(expected), expected);
  }
  assert.notEqual(idempotencyLabel('PAY-10', 'a'), idempotencyLabel('PAY-11', 'a'));
  assert.match(idempotencyLabel('PAY-10', 'a'), /^changelens-[0-9a-f]{12}$/);
});


// ---------------------------------------------------------------------
// Release analysis carries S1 (one request for the panel)
// ---------------------------------------------------------------------

test('The release analysis returns the plan tracker and permissions with M4 and M5', async () => {
  const stored = { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: createSnapshot() };
  const snapshotRepository = { async getLatest() { return stored; }, async get() { return stored; } };
  const incidentMemoryHandler = async () => ({ success: true, result: baseAnalysis().modules.M2 });

  const { buildApprovedPlan, attachWork } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  let record = { ...buildApprovedPlan({ m4: baseAnalysis().modules.M4, issueKey: 'PAY-10', actor: 'x', now: NOW }), revision: 1 };
  record = attachWork(record, { actionId: record.items[0].actionId, work: { issueKey: 'PAY-700', issueId: '700', mode: 'created' }, actor: 'x', now: NOW });

  const storage = memoryStorage();
  const planRepository = new MitigationPlanRepository({ storage });
  await planRepository.save('PAY-10', record, 0);

  const loadWorkflow = createMitigationWorkflowLoader({
    planRepository,
    jiraClient: {
      async fetchWork() { const entry = { id: '700', key: 'PAY-700', workStatus: 'done', status: 'Done' }; return { issues: new Map([['700', entry]]), missing: [] }; },
      async getPermissions() { return { edit: true, create: true, assign: true, link: true }; }
    },
    logger: QUIET
  });

  const handle = createReleaseConfidenceRequestHandler({ snapshotRepository, incidentMemoryHandler, loadWorkflow, logger: QUIET });
  const response = await handle({ payload: {}, context: CONTEXT });

  assert.equal(response.success, true);
  assert.equal(response.mitigation.module, 'S1');
  assert.equal(response.mitigation.summary.counts.done, 1);
  assert.equal(response.mitigationAccess.canCreate, true);
  assert.equal(response.remediation.data.actions.find(action => action.id === record.items[0].actionId).status, 'done');
  assert.equal(response.result.summary.mitigationPlan.done, 1);

  // Without a loader the response is unchanged (back compatible).
  const plain = await createReleaseConfidenceRequestHandler({ snapshotRepository, incidentMemoryHandler, logger: QUIET })({ payload: {}, context: CONTEXT });
  assert.equal('mitigation' in plain, false);

  // A failing loader never fails the analysis.
  const broken = await createReleaseConfidenceRequestHandler({ snapshotRepository, incidentMemoryHandler, loadWorkflow: async () => { throw new Error('x'); }, logger: QUIET })({ payload: {}, context: CONTEXT });
  assert.equal(broken.success, true);
  assert.equal(broken.mitigation.status, 'not_executed');
  assert.equal(broken.mitigationAccess.canApprove, false);
});


// ---------------------------------------------------------------------
// Rovo
// ---------------------------------------------------------------------

test('Rovo action numbers parse strictly', () => {
  assert.deepEqual(parseActionNumbers(undefined), { all: true, numbers: [] });
  assert.deepEqual(parseActionNumbers(' ALL '), { all: true, numbers: [] });
  assert.deepEqual(parseActionNumbers('1, 3;#3 4'), { all: false, numbers: [1, 3, 4] });
  assert.equal(parseActionNumbers('1, drop table'), null);
  assert.equal(parseActionNumbers('0'), null);
});


function rovoAuthorization() {
  const service = new RovoAuthorizationService({ requestJira: async () => ({ ok: true, json: async () => ({}) }) });
  service.authorizeIssue = async (issueKey, context) => (context?.principal?.accountId
    ? { authorized: true, accountId: context.principal.accountId, issueKey, issueId: '10010' }
    : { authorized: false, code: 'AUTHENTICATION_REQUIRED', message: 'An authenticated user context is required.' });
  return service;
}


test('Rovo cannot create work without an approved plan and maps numbers to actions', async () => {
  const storage = memoryStorage();
  const planRepository = new MitigationPlanRepository({ storage });
  const received = [];
  const action = createTrackMitigationWorkAction({
    authorizationService: rovoAuthorization(),
    planRepository,
    mitigationHandler: async request => { received.push(request); return { success: true, created: [{ actionId: request.payload.actionIds[0], issueKey: 'PAY-800' }], reused: [], failed: [], notes: [] }; },
    logger: QUIET
  });
  const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';
  const context = {
    principal: { accountId: 'user-1' },
    installation: { contexts: [{ cloudId: CLOUD_ID }] }
  };
  const payload = fields => ({ ...fields, context: { cloudId: CLOUD_ID } });

  assert.equal((await action(payload({ issueKey: 'PAY-10' }), context)).error.code, 'NO_APPROVED_PLAN');
  assert.equal(received.length, 0);

  // Cloud and installation context are required for the write action too.
  assert.equal(
    (await action({ issueKey: 'PAY-10' }, context)).error.code,
    'CLOUD_CONTEXT_UNAVAILABLE'
  );
  assert.equal(
    (await action(
      { issueKey: 'PAY-10', context: { cloudId: '11111111-1111-4111-8111-111111111111' } },
      context
    )).error.code,
    'CLOUD_CONTEXT_MISMATCH'
  );

  const { buildApprovedPlan } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  const record = buildApprovedPlan({ m4: baseAnalysis().modules.M4, issueKey: 'PAY-10', actor: 'x', now: NOW });
  await planRepository.save('PAY-10', record, 0);

  assert.equal((await action(payload({ issueKey: 'PAY-10', actions: '99' }), context)).error.code, 'INVALID_ACTIONS');
  assert.equal((await action(payload({ issueKey: 'PAY-10', actions: 'x' }), context)).error.code, 'INVALID_ACTIONS');

  const response = await action(payload({ issueKey: 'PAY-10', actions: '2' }), context);
  assert.equal(response.success, true);
  assert.deepEqual(received[0].payload, { operation: 'create-work', actionIds: [record.items[1].actionId], revision: 1 });
  assert.equal(received[0].context.accountId, 'user-1', 'identity comes from the invocation');
  assert.equal(response.created[0].action, record.items[1].title);

  assert.equal((await action(payload({ issueKey: 'PAY-10' }), {})).success, false, 'needs an authenticated principal');
});


test('Rovo reads the plan in plain words', async () => {
  const m4 = baseAnalysis().modules.M4;
  const notApproved = serializeMitigationForRovo({ mitigation: null, remediation: m4, access: { canApprove: true } });
  assert.equal(notApproved.approved, false);
  assert.match(notApproved.message, /ChangeLens panel/);
  assert.ok(notApproved.proposedActions.length > 0);

  const { buildApprovedPlan } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  const record = { ...buildApprovedPlan({ m4, issueKey: 'PAY-10', actor: 'x', now: NOW }), revision: 1 };
  const s1 = baseAnalysis(workflowFor(record)).modules.S1;
  const view = serializeMitigationForRovo({ mitigation: s1, remediation: m4, access: { canCreate: true } });

  assert.equal(view.approved, true);
  assert.equal(view.actions[0].number, 1);
  assert.match(view.actions[0].status, /not yet tracked/);
  assert.ok(!JSON.stringify(view).includes('M4:action:'), 'no internal IDs');
  assert.ok(!/"not-tracked"|"P1"/.test(JSON.stringify(view)), 'no raw codes');

  const getAction = createGetMitigationPlanAction({
    authorizationService: rovoAuthorization(),
    snapshotRepository: { async getLatest() { return { snapshotId: TEST_SNAPSHOT_ID, createdAt: new Date().toISOString(), snapshot: createSnapshot() }; } },
    contextDiscoveryService: {},
    requestHandler: async () => ({ success: true, remediation: m4, mitigation: s1, mitigationAccess: { canCreate: true } }),
    logger: QUIET
  });
  const CLOUD_ID = '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';
  const result = await getAction(
    { issueKey: 'PAY-10', context: { cloudId: CLOUD_ID } },
    { principal: { accountId: 'user-1' }, installation: { contexts: [{ cloudId: CLOUD_ID }] } }
  );
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.mitigationPlan.approved, true);
});


// ---------------------------------------------------------------------
// Manifest and prompt
// ---------------------------------------------------------------------

test('Manifest registers both S1 actions, the write scope and valid descriptions', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const index = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  for (const key of ['get-mitigation-plan', 'track-mitigation-work']) {
    assert.ok(manifest.includes(`- key: ${key}`), key);
    assert.ok(manifest.includes(`        - ${key}`), `${key} on the agent`);
  }

  assert.match(manifest, /function: rovo-track-handler\n\s+actionVerb: CREATE/);
  assert.match(manifest, /function: rovo-plan-handler\n\s+actionVerb: GET/);
  assert.match(manifest, /- write:jira-work/);
  assert.match(manifest, /- read:jira-user/);
  assert.match(index, /getMitigationPlanForRovo,\n\s+trackMitigationWorkForRovo/);
  assert.match(index, /registerMitigationResolvers/);

  // Every action description fits Forge's 255 character limit.
  const descriptions = [...manifest.matchAll(/description: >\n((?:        .*\n)+)/g)].map(match => match[1].replace(/\s+/g, ' ').trim());
  assert.ok(descriptions.length >= 7);
  for (const description of descriptions) assert.ok(description.length <= 255, description);

  // Function keys stay short.
  for (const [, key] of manifest.matchAll(/- key: (rovo-[a-z-]+)/g)) assert.ok(key.length <= 23, key);
});


test('The agent prompt requires confirmation before creating work and forbids approving plans', () => {
  const prompt = readFileSync(new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(prompt, /Ask the user to confirm/);
  assert.match(prompt, /you cannot approve it/);
  assert.match(prompt, /Never call\ntrack-mitigation-work on your own initiative/);
  assert.match(prompt, /Done in Jira means the work is finished,\n  not that the risk is verified/);
});


// ---------------------------------------------------------------------
// Panel selectors
// ---------------------------------------------------------------------

test('Panel: review form defaults, validation and payload', () => {
  const m4 = baseAnalysis().modules.M4;
  const actions = selectReviewActions(m4);
  assert.equal(actions.length, m4.data.actions.filter(action => action.status !== 'done').length);

  const edits = initialReviewEdits(actions);
  assert.equal(validateReview(actions, edits).valid, true);
  assert.deepEqual(reviewPayload(actions, edits), {}, 'unchanged proposal sends no edits');

  const first = actions[0].id;
  edits[first] = { ...edits[first], include: false, dropReason: '' };
  const invalid = validateReview(actions, edits);
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors[first], /does not resolve the risk/);

  edits[first].dropReason = 'Handled by platform';
  edits[actions[1].id] = { ...edits[actions[1].id], dueDate: '2026-12-20', owner: { accountId: 'a9', displayName: 'Kim' } };
  const payload = reviewPayload(actions, edits);
  assert.deepEqual(payload[first], { include: false, dropReason: 'Handled by platform' });
  assert.equal(payload[actions[1].id].dueDate, '2026-12-20');
  assert.deepEqual(payload[actions[1].id].owner, { accountId: 'a9', displayName: 'Kim' });

  const all = Object.fromEntries(actions.map(action => [action.id, { include: false, dropReason: 'x' }]));
  assert.equal(validateReview(actions, all).errors._plan, 'Keep at least one action in the plan.');
});


test('Panel: tracker model for loading, not approved and approved plans', () => {
  const m4 = baseAnalysis().modules.M4;
  const remediation = { status: 'ready', result: m4 };

  assert.equal(selectMitigationTracker({ status: 'loading' }, remediation).status, 'loading');
  assert.equal(selectMitigationTracker({ status: 'ready' }, { status: 'unavailable', error: 'x' }).status, 'unavailable');

  const pending = selectMitigationTracker({ status: 'ready', result: null, access: { canApprove: true } }, remediation);
  assert.equal(pending.status, 'not-approved');
  assert.equal(pending.planId, m4.data.mitigationPlan.id);
  assert.match(pending.message, /approve/);
  assert.equal(describeMitigation({ status: 'ready', result: null }, remediation), 'Plan not approved yet');
});


test('Panel: approved tracker matches S1 counts', async () => {
  const m4 = baseAnalysis().modules.M4;
  const { buildApprovedPlan } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  const record = { ...buildApprovedPlan({ m4, issueKey: 'PAY-10', actor: 'x', now: NOW, edits: { [m4.data.actions[0].id]: { dueDate: '2026-12-01' } } }), revision: 3 };
  const analysis = baseAnalysis(workflowFor(record));

  const model = selectMitigationTracker(
    { status: 'ready', result: analysis.modules.S1, access: { canCreate: true } },
    { status: 'ready', result: analysis.modules.M4 }
  );

  assert.equal(model.status, 'approved');
  assert.equal(model.revision, 3);
  assert.equal(model.items.length, record.items.length);
  assert.equal(model.untrackedActionIds.length, analysis.modules.S1.summary.counts.notTracked);
  assert.equal(model.items[0].statusTone, 'danger', 'overdue items stand out');
  assert.ok(model.chips.some(chip => chip.id === 'must-do'));
  assert.ok(model.chips.some(chip => chip.id === 'overdue'));
  assert.equal(describeMitigation({ status: 'ready', result: analysis.modules.S1 }, { status: 'ready', result: analysis.modules.M4 }), `Approved, not yet tracked · 0 of ${model.progressTotal} done`);
});


// ---------------------------------------------------------------------
// Review fixes
// ---------------------------------------------------------------------

test('An issue someone stopped tracking is never re-attached by Create', async () => {
  const m4 = baseAnalysis().modules.M4;
  const first = m4.data.actions[0].id;
  const h = harness({ existing: [{ id: '9100', key: 'PAY-9100', labels: [idempotencyLabel('PAY-10', first)], actionId: first, changeKey: 'PAY-10' }] });
  await approvePlan(h);

  let record = await h.planRepository.get('PAY-10');
  const created = await h.call({ operation: 'create-work', actionIds: [first], revision: record.revision });
  assert.deepEqual(created.reused.map(entry => entry.issueKey), ['PAY-9100']);

  record = await h.planRepository.get('PAY-10');
  await h.call({ operation: 'unlink-work', actionId: first, revision: record.revision });

  record = await h.planRepository.get('PAY-10');
  const again = await h.call({ operation: 'create-work', actionIds: [first], revision: record.revision });
  assert.equal(again.reused.length, 0);
  assert.equal(again.created.length, 1);
});


test('Approval and amendments recompute the plan for the reviewed snapshot', async () => {
  const storage = memoryStorage();
  const planRepository = new MitigationPlanRepository({ storage });
  const seen = [];
  const handle = createMitigationRequestHandler({
    planRepository,
    jiraClient: fakeJira(),
    analyzeChange: async request => { seen.push(request.payload); return { success: true, remediation: baseAnalysis().modules.M4 }; },
    now: () => NOW,
    logger: QUIET
  });
  const m4 = baseAnalysis().modules.M4;
  await handle({ payload: { operation: 'approve', expectedPlanId: m4.data.mitigationPlan.id, snapshotId: TEST_SNAPSHOT_ID }, context: CONTEXT });
  assert.deepEqual(seen[0], { snapshotId: TEST_SNAPSHOT_ID });

  const model = selectMitigationTracker({ status: 'ready', result: null, access: {} }, { status: 'ready', result: m4 });
  assert.equal(model.snapshotId, m4.snapshotId);
});


test('Existing Jira work M4 found is offered for linking, and coverage lists what needs attention first', async () => {
  const m4 = baseAnalysis().modules.M4;
  const { buildApprovedPlan } = await import('../src/modules/mitigation-management/services/plan-model.service.js');
  const withWork = m4.data.actions.find(action => (action.trackedBy || []).length > 0 && action.status !== 'done');
  assert.ok(withWork, 'fixture has an action with connected work');

  const record = { ...buildApprovedPlan({ m4, issueKey: 'PAY-10', actor: 'x', now: NOW, edits: { [m4.data.actions[0].id]: { include: false, dropReason: 'Accepted' } } }), revision: 1 };
  const s1 = baseAnalysis(workflowFor(record)).modules.S1;

  const item = s1.data.items.find(entry => entry.actionId === withWork.id);
  assert.deepEqual(item.relatedWork.map(work => work.key), withWork.trackedBy.map(work => work.key).slice(0, 3));

  const order = ['not-in-plan', 'accepted', 'planned', 'tracked', 'in-progress', 'covered-elsewhere', 'mitigated'];
  const ranks = s1.data.riskCoverage.map(entry => order.indexOf(entry.coverage));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
});
