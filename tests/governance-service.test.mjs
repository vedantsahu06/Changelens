/**
 * M3 Change Governance — persistence, lifecycle operations, security,
 * redaction, Jira mitigation tasks and the resolver request handler.
 *
 * Forge storage and Jira are replaced by in-memory fakes; the real
 * repository, service and request handler are tested.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createGovernanceService,
  GovernanceRepository,
  GovernanceConflictError,
  STATUS,
  RULES,
  EVIDENCE_STATUS,
  EVIDENCE_TYPES,
  ACKNOWLEDGEMENT_TYPES
} from '../src/modules/governance/index.js';

import {
  createGovernanceRequestHandler
} from '../src/modules/governance/services/governance-request.service.js';

import {
  ROOT,
  PEOPLE,
  governanceSnapshot,
  governanceM1,
  governanceM2
} from './fixtures/governance-inputs.mjs';


const QUIET = { warn() {}, error() {}, info() {} };


// ---------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------

function memoryStorage() {
  const map = new Map();

  return {
    map,
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async set(key, value, options = {}) {
      if (options.keyPolicy === 'FAIL_IF_EXISTS' && map.has(key)) {
        throw new Error('KEY_ALREADY_EXISTS');
      }
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    }
  };
}


/**
 * Jira/Confluence as seen by one user. `visibleIssues` maps key -> status
 * category; issues not listed are inaccessible.
 */
function fakeJira({
  visibleIssues = { 'DEP-1': 'indeterminate', 'DEP-2': 'done', 'DEP-3': 'new', 'OPS-1': 'done', 'OPS-5': 'done', 'OPS-9': 'done', 'QA-1': 'done', 'QA-2': 'indeterminate' },
  visiblePages = ['100', '101', '104', '555'],
  issueCheckFails = false,
  linkFails = false
} = {}) {
  const calls = { createIssue: [], createIssueLink: [], findIssueByLabel: 0, fetchIssues: [] };
  const created = [];
  let next = 100;

  return {
    calls,
    created,
    linkFails,
    async fetchIssues(keys) {
      calls.fetchIssues.push(keys);
      if (issueCheckFails) return { issues: new Map(), inaccessible: [], failed: true };

      const issues = new Map();
      for (const key of keys) {
        if (visibleIssues[key]) {
          issues.set(key, { id: `id-${key}`, key, status: visibleIssues[key] === 'done' ? 'Done' : 'In Progress', statusCategory: visibleIssues[key] });
        }
      }
      return { issues, inaccessible: keys.filter(key => !issues.has(key)), failed: false };
    },
    async fetchPages(ids) {
      const pages = new Map();
      for (const id of ids) {
        if (visiblePages.includes(String(id))) pages.set(String(id), { id: String(id), version: 3, updatedAt: '2026-06-01T00:00:00.000Z' });
      }
      return { pages, inaccessible: ids.filter(id => !pages.has(String(id))), failed: [] };
    },
    async findIssueByLabel(label) {
      calls.findIssueByLabel += 1;
      const issue = created.find(item => item.fields.labels.includes(label));
      return issue ? { id: issue.id, key: issue.key } : null;
    },
    async getCreatableIssueTypes() {
      return [{ id: '5', name: 'Sub-task', subtask: true }, { id: '3', name: 'Task', subtask: false }];
    },
    async createIssue(fields) {
      calls.createIssue.push(fields);
      next += 1;
      const issue = { id: String(9000 + next), key: `CHG-${next}`, fields };
      created.push(issue);
      return { ok: true, id: issue.id, key: issue.key };
    },
    async getIssueLinkTypes() {
      return [{ id: '1', name: 'Relates' }];
    },
    async createIssueLink(link) {
      calls.createIssueLink.push(link);
      return { ok: !this.linkFails, status: this.linkFails ? 500 : 201 };
    }
  };
}


const FULL = { canBrowse: true, canEdit: true, canAdminister: true, canCreateTasks: true };

function ctxFor(accountId, permissions = FULL, displayName = null) {
  return {
    accountId,
    displayName,
    issue: { id: ROOT.id, key: ROOT.key, projectId: ROOT.projectId, projectKey: ROOT.projectKey, assigneeAccountId: PEOPLE.assignee.accountId },
    permissions
  };
}

const EDITOR = ctxFor('acc-editor', { canBrowse: true, canEdit: true });
const VERIFIER = ctxFor('acc-verifier', { canBrowse: true, canEdit: true });
const VIEWER = ctxFor('acc-viewer', { canBrowse: true });
const ADMIN = ctxFor('acc-admin', FULL);
const ASSIGNEE = ctxFor(PEOPLE.assignee.accountId, { canBrowse: true, canEdit: true });


function upstream({ m1 = governanceM1(), m2 = governanceM2(), snapshot = governanceSnapshot() } = {}) {
  return { snapshot, snapshotId: 'snap-1', m1, m2 };
}


function setup({ jira = fakeJira(), storage = memoryStorage() } = {}) {
  let tick = 0;

  const repository = new GovernanceRepository({ storage });

  const service = createGovernanceService({
    repository,
    jira,
    clock: () => new Date(Date.UTC(2026, 5, 2, 0, 0, tick++)).toISOString(),
    logger: QUIET
  });

  return { service, repository, jira, storage };
}


async function evaluated(options) {
  const env = setup(options);
  const overview = await env.service.evaluate(EDITOR, upstream());
  return { ...env, overview };
}

const find = (overview, predicate) => overview.obligations.find(predicate);

const byRule = (overview, rule) => overview.obligations.filter(item => item.ruleKey === rule);

async function stored(env, id) {
  const state = await env.repository.getState(ROOT.id);
  return state.obligations.find(item => item.id === id);
}

async function rejects(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}


// ---------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------

test('Governance state is stored compressed with a checksum and revision', async () => {
  const { repository, storage, overview } = await evaluated();

  assert.equal(overview.evaluated, true);
  assert.equal(overview.revision, 1);

  const keys = [...storage.map.keys()];

  assert.ok(keys.includes(`governance:v1:issue:${ROOT.id}:head`));
  assert.ok(keys.includes(`governance:v1:issue:${ROOT.id}:rev:1`));

  const record = storage.map.get(`governance:v1:issue:${ROOT.id}:rev:1`);
  assert.equal(record.encoding, 'gzip-base64');
  assert.match(record.checksum, /^[a-f0-9]{64}$/);

  const state = await repository.getState(ROOT.id);
  assert.equal(state.issueKey, ROOT.key);
  assert.ok(state.obligations.length > 0);
});

test('Tampered governance records are rejected', async () => {
  const { repository, storage } = await evaluated();

  const key = `governance:v1:issue:${ROOT.id}:rev:1`;
  const record = storage.map.get(key);

  storage.map.set(key, { ...record, checksum: 'f'.repeat(64) });

  await assert.rejects(repository.getState(ROOT.id), /integrity/);
});

test('Concurrent writers of the same revision conflict instead of overwriting', async () => {
  const { repository } = await evaluated();

  const first = await repository.getState(ROOT.id);
  const second = await repository.getState(ROOT.id);

  await repository.saveState({ ...first, obligations: first.obligations.slice(0, 1) });

  await assert.rejects(repository.saveState(second), GovernanceConflictError);

  // The first writer's state is the one stored.
  const latest = await repository.getState(ROOT.id);
  assert.equal(latest.obligations.length, 1);
  assert.equal(latest.revision, 2);
});

test('An interrupted write (revision stored, head not updated) is still read', async () => {
  const { repository, storage } = await evaluated();

  const state = await repository.getState(ROOT.id);
  await repository.saveState(state);

  // Simulate a lost head update.
  storage.map.set(`governance:v1:issue:${ROOT.id}:head`, { revision: 1, issueId: ROOT.id });

  assert.equal((await repository.getState(ROOT.id)).revision, 2);
});

test('Storage keys require a numeric issue ID', async () => {
  const repository = new GovernanceRepository({ storage: memoryStorage() });

  await assert.rejects(repository.getState('PAY-1'), /valid Jira issue ID/);
  await assert.rejects(repository.getState('1:rev:2'), /valid Jira issue ID/);
});


// ---------------------------------------------------------------------
// Evaluation and refresh
// ---------------------------------------------------------------------

test('Evaluating requires edit permission', async () => {
  const { service } = setup();

  await rejects(service.evaluate(VIEWER, upstream()), 'FORBIDDEN');
});

test('A snapshot for another issue is rejected', async () => {
  const { service } = setup();
  const snapshot = governanceSnapshot();
  snapshot.context.jira.issue.id = '99999';

  await rejects(service.evaluate(EDITOR, upstream({ snapshot })), 'CONTEXT_IDENTITY_MISMATCH');
});

test('Refreshing keeps one record per obligation and records what changed', async () => {
  const { service, overview } = await evaluated();

  const again = await service.evaluate(EDITOR, upstream());

  assert.equal(again.obligations.length, overview.obligations.length);
  assert.equal(again.changes.created, 0);
  assert.equal(again.changes.updated, overview.obligations.length);
  assert.equal(again.revision, 2);
});

test('Overview reports counts, last evaluation and permissions', async () => {
  const { service } = await evaluated();

  const overview = await service.getOverview(VIEWER);

  assert.equal(overview.summary.total, overview.obligations.length);
  assert.equal(overview.summary.open, overview.obligations.length);
  assert.equal(overview.lastEvaluation.evaluatedBy, 'acc-editor');
  assert.equal(overview.lastEvaluation.policyChangedSinceEvaluation, false);
  assert.deepEqual(overview.permissions, { canView: true, canEdit: false, canCreateTasks: false, canAdminister: false });

  // Open obligations come first, by severity.
  const severities = overview.obligations.map(item => item.severity);
  assert.equal(severities[0], 'high');
});

test('An issue never evaluated has an empty overview', async () => {
  const { service } = setup();

  const overview = await service.getOverview(VIEWER);

  assert.equal(overview.evaluated, false);
  assert.deepEqual(overview.obligations, []);
});

test('Obligations can be filtered; invalid filters are rejected', async () => {
  const { service } = await evaluated();

  const dependencies = await service.getObligations(VIEWER, { rule: RULES.UNRESOLVED_DEPENDENCY });
  assert.ok(dependencies.obligations.length > 0);
  assert.ok(dependencies.obligations.every(item => item.ruleKey === RULES.UNRESOLVED_DEPENDENCY));

  const high = await service.getObligations(VIEWER, { severity: 'high', status: STATUS.REQUIRED });
  assert.ok(high.obligations.every(item => item.severity === 'high'));

  const unassigned = await service.getObligations(VIEWER, { owner: 'unassigned' });
  assert.ok(unassigned.obligations.every(item => !item.owner.accountId));

  await rejects(service.getObligations(VIEWER, { severity: 'urgent' }), 'INVALID_FILTER');
  await rejects(service.getObligations(VIEWER, { project: 'X' }), 'INVALID_FILTER');
});


// ---------------------------------------------------------------------
// Confidentiality
// ---------------------------------------------------------------------

test('Obligations about inaccessible issues are redacted for that viewer', async () => {
  const { repository } = await evaluated();

  // A viewer who cannot see DEP-1.
  const restricted = createGovernanceService({
    repository,
    jira: fakeJira({ visibleIssues: { 'DEP-2': 'done', 'DEP-3': 'new', 'OPS-1': 'done', 'OPS-5': 'done', 'OPS-9': 'done' } }),
    logger: QUIET
  });

  const overview = await restricted.getOverview(VIEWER);

  const hidden = overview.obligations.filter(item => item.restricted);

  assert.ok(hidden.length >= 1);
  assert.ok(hidden.every(item => item.title === 'Restricted obligation'));
  assert.ok(!JSON.stringify(overview.obligations).includes('Upgrade gateway SDK'));

  const detail = await restricted.getObligation(VIEWER, { obligationId: hidden[0].id });
  assert.equal(detail.obligation.restricted, true);
  assert.deepEqual(detail.obligation.evidence, []);
  assert.equal(detail.obligation.recommendation, null);
});

test('If access cannot be checked, referenced obligations are redacted (fail closed)', async () => {
  const { repository } = await evaluated();

  const failing = createGovernanceService({ repository, jira: fakeJira({ issueCheckFails: true }), logger: QUIET });

  const overview = await failing.getOverview(VIEWER);

  const dependency = byRule(overview, RULES.UNRESOLVED_DEPENDENCY);
  assert.ok(dependency.every(item => item.restricted));
  assert.equal(overview.accessCheckFailed, true);
});

test('Inaccessible Confluence documents are not exposed', async () => {
  const { repository } = await evaluated();

  const noPages = createGovernanceService({ repository, jira: fakeJira({ visiblePages: [] }), logger: QUIET });

  const overview = await noPages.getOverview(VIEWER);

  const documents = byRule(overview, RULES.STALE_DOCUMENTATION);
  assert.ok(documents.length > 0);
  assert.ok(documents.every(item => item.restricted));
  assert.ok(!JSON.stringify(overview.obligations).includes('Payments runbook'));
});

test('Text resembling issue keys does not cause redaction', async () => {
  const snapshot = governanceSnapshot();
  snapshot.context.confluence.documents[0].title = 'UTF-8 and SHA-256 runbook';

  const env = setup();
  await env.service.evaluate(EDITOR, upstream({ snapshot }));

  const overview = await env.service.getOverview(VIEWER);
  const runbook = find(overview, item => item.title.includes('SHA-256'));

  assert.ok(runbook);
  assert.equal(runbook.restricted, false);
});

test('M4 receives only obligations the user can access', async () => {
  const { repository } = await evaluated();

  const restricted = createGovernanceService({
    repository,
    jira: fakeJira({ visibleIssues: {} , visiblePages: [] }),
    logger: QUIET
  });

  const result = await restricted.moduleResult(VIEWER, 'snap-1');

  assert.equal(result.module, 'M3');
  assert.equal(result.metadata.stateful, true);
  assert.ok(result.limitations.some(item => item.code === 'RESTRICTED_OBLIGATIONS'));
  assert.ok(!JSON.stringify(result).includes('DEP-1'));
});


// ---------------------------------------------------------------------
// Owner assignment
// ---------------------------------------------------------------------

test('Owners can only be people from the change context or the acting user', async () => {
  const { service, overview } = await evaluated();
  const obligation = byRule(overview, RULES.CROSS_TEAM_REVIEW)[0];

  await rejects(
    service.assignOwner(EDITOR, { obligationId: obligation.id, accountId: 'acc-stranger' }),
    'INVALID_OWNER'
  );

  await rejects(
    service.assignOwner(EDITOR, { obligationId: obligation.id, accountId: 'bad id with spaces' }),
    'INVALID_OWNER'
  );

  const assigned = await service.assignOwner(EDITOR, { obligationId: obligation.id, accountId: PEOPLE.approver.accountId });

  assert.equal(assigned.obligation.owner.accountId, PEOPLE.approver.accountId);
  assert.equal(assigned.obligation.owner.assignmentStatus, 'assigned');
  assert.equal(assigned.obligation.owner.assignedBy, 'acc-editor');

  const self = await service.assignOwner(EDITOR, { obligationId: obligation.id, accountId: 'acc-editor' });
  assert.equal(self.obligation.owner.accountId, 'acc-editor');

  await rejects(service.assignOwner(VIEWER, { obligationId: obligation.id, accountId: 'acc-viewer' }), 'FORBIDDEN');
});

test('Manually assigned owners survive refresh', async () => {
  const { service, overview } = await evaluated();
  const obligation = byRule(overview, RULES.UNRESOLVED_DEPENDENCY)[0];

  await service.assignOwner(EDITOR, { obligationId: obligation.id, accountId: PEOPLE.reporter.accountId });
  await service.evaluate(EDITOR, upstream());

  const detail = await service.getObligation(VIEWER, { obligationId: obligation.id });
  assert.equal(detail.obligation.owner.accountId, PEOPLE.reporter.accountId);
});

test('Unknown or malformed obligation IDs are rejected', async () => {
  const { service } = await evaluated();

  await rejects(service.getObligation(VIEWER, { obligationId: '../x' }), 'INVALID_OBLIGATION_ID');
  await rejects(service.getObligation(VIEWER, { obligationId: 'm3:unresolved-dependency:nope-0000000000' }), 'OBLIGATION_NOT_FOUND');
});


// ---------------------------------------------------------------------
// Status and evidence
// ---------------------------------------------------------------------

function validationObligation(overview) {
  return byRule(overview, RULES.MISSING_VALIDATION_EVIDENCE)[0];
}

test('Status cannot be set to verified or waived directly', async () => {
  const { service, overview } = await evaluated();
  const { id } = validationObligation(overview);

  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: STATUS.VERIFIED }), 'INVALID_TRANSITION');
  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: STATUS.WAIVED }), 'INVALID_TRANSITION');
  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: 'DONE' }), 'INVALID_STATUS');
  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: STATUS.PENDING_VERIFICATION }), 'EVIDENCE_REQUIRED');
  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: STATUS.BLOCKED }), 'REASON_REQUIRED');

  const started = await service.updateStatus(EDITOR, { obligationId: id, status: STATUS.IN_PROGRESS });
  assert.equal(started.obligation.status, STATUS.IN_PROGRESS);

  const blocked = await service.updateStatus(EDITOR, { obligationId: id, status: STATUS.BLOCKED, reason: 'Waiting for CI capacity.' });
  assert.equal(blocked.obligation.status, STATUS.BLOCKED);
  assert.equal(blocked.obligation.statusReason, 'Waiting for CI capacity.');
});

test('Evidence is validated and access-checked when submitted', async () => {
  const { service, overview } = await evaluated();
  const { id } = validationObligation(overview);

  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: 'screenshot', reference: 'x', description: 'd' }), 'INVALID_EVIDENCE');
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.TEST_EXECUTION, reference: 'http://ci/run/1', description: 'Run' }), 'INVALID_EVIDENCE');
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.TEST_EXECUTION, reference: 'javascript:alert(1)', description: 'Run' }), 'INVALID_EVIDENCE');
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.JIRA_ISSUE, reference: 'SECRET-1', description: 'Tests' }), 'EVIDENCE_INACCESSIBLE');
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.JIRA_ISSUE, reference: 'not a key', description: 'Tests' }), 'INVALID_EVIDENCE');
  // Validation evidence does not accept Confluence pages.
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.CONFLUENCE_PAGE, reference: '555', description: 'Page' }), 'INVALID_EVIDENCE');
  await rejects(service.submitEvidence(EDITOR, { obligationId: id, type: EVIDENCE_TYPES.TEST_EXECUTION, reference: 'https://ci/run/1', description: '' }), 'INVALID_EVIDENCE');

  const submitted = await service.submitEvidence(EDITOR, {
    obligationId: id,
    type: EVIDENCE_TYPES.TEST_EXECUTION,
    reference: 'https://ci.example.com/run/42',
    description: 'Retry regression suite passed.'
  });

  const [evidence] = submitted.obligation.evidence;

  assert.equal(evidence.verificationStatus, EVIDENCE_STATUS.SUBMITTED);
  assert.equal(evidence.submittedBy, 'acc-editor');
  assert.equal(evidence.accessCheck, 'not-checked');
  // Submitting evidence does not verify anything.
  assert.equal(submitted.obligation.status, STATUS.REQUIRED);
});

test('Evidence must be verified by someone independent, with confirmation', async () => {
  const { service, overview } = await evaluated();
  const { id } = validationObligation(overview);

  const submitted = await service.submitEvidence(EDITOR, {
    obligationId: id,
    type: EVIDENCE_TYPES.TEST_EXECUTION,
    reference: 'https://ci.example.com/run/42',
    description: 'Retry regression suite passed.'
  });

  const evidenceId = submitted.obligation.evidence[0].id;

  await service.updateStatus(EDITOR, { obligationId: id, status: STATUS.PENDING_VERIFICATION });

  await rejects(service.verifyEvidence(VERIFIER, { obligationId: id, evidenceId, decision: 'accept' }), 'CONFIRMATION_REQUIRED');
  await rejects(service.verifyEvidence(EDITOR, { obligationId: id, evidenceId, decision: 'accept', confirm: true }), 'INDEPENDENT_VERIFIER_REQUIRED');
  await rejects(service.verifyEvidence(ASSIGNEE, { obligationId: id, evidenceId, decision: 'accept', confirm: true }), 'INDEPENDENT_VERIFIER_REQUIRED');
  await rejects(service.verifyEvidence(VIEWER, { obligationId: id, evidenceId, decision: 'accept', confirm: true }), 'FORBIDDEN');

  const verified = await service.verifyEvidence(VERIFIER, { obligationId: id, evidenceId, decision: 'accept', confirm: true });

  assert.equal(verified.outcome, 'verified');
  assert.equal(verified.obligation.status, STATUS.VERIFIED);
  assert.equal(verified.obligation.verifiedBy, 'acc-verifier');
  assert.equal(verified.summary.verified, 1);

  // A verified obligation cannot be changed further.
  await rejects(service.updateStatus(EDITOR, { obligationId: id, status: STATUS.IN_PROGRESS }), 'INVALID_TRANSITION');
});

test('Rejected evidence needs a reason and leaves the obligation open', async () => {
  const { service, overview } = await evaluated();
  const { id } = validationObligation(overview);

  const submitted = await service.submitEvidence(EDITOR, {
    obligationId: id, type: EVIDENCE_TYPES.OTHER, reference: 'Manual test log 7', description: 'Manual test'
  });

  const evidenceId = submitted.obligation.evidence[0].id;

  await rejects(service.verifyEvidence(VERIFIER, { obligationId: id, evidenceId, decision: 'reject', confirm: true }), 'REASON_REQUIRED');

  const rejected = await service.verifyEvidence(VERIFIER, {
    obligationId: id, evidenceId, decision: 'reject', note: 'Log does not cover retries.', confirm: true
  });

  assert.equal(rejected.obligation.evidence[0].verificationStatus, EVIDENCE_STATUS.REJECTED);
  assert.equal(rejected.obligation.status, STATUS.REQUIRED);
});

test('Jira evidence must be done when verified, and inaccessible evidence is never accepted', async () => {
  const env = await evaluated();
  const { id } = validationObligation(env.overview);

  const submitted = await env.service.submitEvidence(EDITOR, {
    obligationId: id, type: EVIDENCE_TYPES.JIRA_ISSUE, reference: 'QA-2', description: 'Test execution issue'
  });

  const evidenceId = submitted.obligation.evidence[0].id;

  await rejects(
    env.service.verifyEvidence(VERIFIER, { obligationId: id, evidenceId, decision: 'accept', confirm: true }),
    'EVIDENCE_NOT_COMPLETE'
  );

  // The verifier cannot see QA-2.
  const blind = createGovernanceService({
    repository: env.repository,
    jira: fakeJira({ visibleIssues: { 'DEP-1': 'indeterminate', 'DEP-2': 'done', 'DEP-3': 'new', 'OPS-1': 'done', 'OPS-5': 'done', 'OPS-9': 'done' } }),
    logger: QUIET
  });

  const result = await blind.verifyEvidence(VERIFIER, { obligationId: id, evidenceId, decision: 'accept', confirm: true });

  assert.equal(result.outcome, 'inaccessible');
  assert.notEqual(result.obligation.status, STATUS.VERIFIED);
  const evidence = (await stored(env, id)).evidence[0];
  assert.equal(evidence.verificationStatus, EVIDENCE_STATUS.INACCESSIBLE);
});


// ---------------------------------------------------------------------
// Acknowledgements
// ---------------------------------------------------------------------

test('Acknowledging a risk is recorded but never resolves the obligation', async () => {
  const { service, overview } = await evaluated();
  const { id } = byRule(overview, RULES.UNRESOLVED_DEPENDENCY)[0];

  await rejects(service.acknowledge(EDITOR, { obligationId: id, type: ACKNOWLEDGEMENT_TYPES.RISK_ACKNOWLEDGED }), 'REASON_REQUIRED');
  await rejects(service.acknowledge(VIEWER, { obligationId: id, type: ACKNOWLEDGEMENT_TYPES.RISK_ACKNOWLEDGED, reason: 'Known' }), 'FORBIDDEN');

  const result = await service.acknowledge(EDITOR, {
    obligationId: id, type: ACKNOWLEDGEMENT_TYPES.RISK_ACKNOWLEDGED, reason: 'We know DEP-1 is late.'
  });

  assert.equal(result.obligation.status, STATUS.REQUIRED);
  assert.equal(result.obligation.acknowledgements.length, 1);
  assert.equal(result.obligation.acknowledgements[0].actorAccountId, 'acc-editor');
});

test('A cross-team review must be recorded by an independent reviewer and verifies the obligation', async () => {
  const { service, overview } = await evaluated();
  const { id } = byRule(overview, RULES.CROSS_TEAM_REVIEW)[0];

  await rejects(
    service.acknowledge(ASSIGNEE, { obligationId: id, type: ACKNOWLEDGEMENT_TYPES.REVIEW_COMPLETED, reason: 'Looks fine.' }),
    'INDEPENDENT_VERIFIER_REQUIRED'
  );

  const approver = ctxFor(PEOPLE.approver.accountId, { canBrowse: true });

  const result = await service.acknowledge(approver, {
    obligationId: id, type: ACKNOWLEDGEMENT_TYPES.REVIEW_COMPLETED, reason: 'Payments reviewed the retry change.'
  });

  assert.equal(result.obligation.status, STATUS.VERIFIED);
  assert.equal(result.obligation.evidence[0].type, EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT);
  assert.equal(result.obligation.evidence[0].verifiedBy, PEOPLE.approver.accountId);

  // Obligations that need no review cannot be "reviewed" closed.
  const validation = validationObligation(overview);
  await rejects(
    service.acknowledge(approver, { obligationId: validation.id, type: ACKNOWLEDGEMENT_TYPES.REVIEW_COMPLETED, reason: 'Fine' }),
    'INVALID_ACKNOWLEDGEMENT'
  );
});


// ---------------------------------------------------------------------
// Waivers
// ---------------------------------------------------------------------

test('Only administrators can waive, with confirmation and a real reason', async () => {
  const { service, overview } = await evaluated();
  const { id } = validationObligation(overview);

  await rejects(service.waive(EDITOR, { obligationId: id, reason: 'Accepted for this release.', confirm: true }), 'FORBIDDEN');
  await rejects(service.waive(ADMIN, { obligationId: id, reason: 'Accepted for this release.' }), 'CONFIRMATION_REQUIRED');
  await rejects(service.waive(ADMIN, { obligationId: id, reason: 'ok', confirm: true }), 'REASON_REQUIRED');

  const result = await service.waive(ADMIN, {
    obligationId: id, reason: 'Covered by the release-wide regression run.', confirm: true
  });

  assert.equal(result.obligation.status, STATUS.WAIVED);
  assert.equal(result.obligation.waiver.authorizedBy, 'acc-admin');
  assert.equal(result.obligation.waiver.originalStatus, STATUS.REQUIRED);
  assert.equal(result.obligation.waiver.policyReference.ruleKey, RULES.MISSING_VALIDATION_EVIDENCE);
  assert.equal(result.summary.waived, 1);
  assert.equal(result.summary.verified, 0);

  await rejects(service.waive(ADMIN, { obligationId: id, reason: 'Covered by the release-wide regression run.', confirm: true }), 'INVALID_TRANSITION');
});

test('Critical obligations cannot be waived under the default policy', async () => {
  const m1 = governanceM1();
  m1.data.blockers[0].severity = 'critical';

  const env = setup();
  const overview = await env.service.evaluate(EDITOR, upstream({ m1 }));
  const critical = find(overview, item => item.severity === 'critical');

  assert.ok(critical);
  assert.equal(critical.availableActions.waive, false);

  await rejects(
    env.service.waive(ADMIN, { obligationId: critical.id, reason: 'We accept this critical risk now.', confirm: true }),
    'WAIVER_NOT_PERMITTED'
  );
});


// ---------------------------------------------------------------------
// Mitigation tasks
// ---------------------------------------------------------------------

test('Mitigation tasks need confirmation and permission', async () => {
  const { service, overview, jira } = await evaluated();
  const { id } = validationObligation(overview);

  await rejects(service.createMitigationTask(ADMIN, { obligationId: id }), 'CONFIRMATION_REQUIRED');
  await rejects(service.createMitigationTask(EDITOR, { obligationId: id, confirm: true }), 'FORBIDDEN');

  assert.equal(jira.calls.createIssue.length, 0);
});

test('A mitigation task is created once, linked, and does not resolve the obligation', async () => {
  const { service, overview, jira } = await evaluated();
  const { id } = validationObligation(overview);

  const first = await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(first.created, true);
  assert.equal(first.linked, true);
  assert.equal(first.obligation.mitigationTask.issueKey, 'CHG-101');
  assert.equal(first.obligation.mitigationTask.linkStatus, 'linked');
  assert.equal(first.obligation.status, STATUS.REQUIRED);

  const [fields] = jira.calls.createIssue;
  assert.equal(fields.project.id, ROOT.projectId);
  assert.equal(fields.issuetype.id, '3'); // Task, never a sub-task
  assert.ok(fields.labels.some(label => /^changelens-gov-[a-f0-9]{16}$/.test(label)));
  assert.equal(fields.assignee, undefined); // derived owners are not assigned
  assert.equal(jira.calls.createIssueLink[0].outwardIssueKey, ROOT.key);

  const second = await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(second.created, false);
  assert.equal(second.obligation.mitigationTask.issueKey, 'CHG-101');
  assert.equal(jira.calls.createIssue.length, 1);
});

test('A task created earlier but not recorded is adopted instead of duplicated', async () => {
  const env = await evaluated();
  const { id } = validationObligation(env.overview);

  // A previous attempt created the task in Jira and then failed to record it.
  const label = (await (async () => {
    await env.service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });
    return env.jira.created[0].fields.labels[0];
  })());

  const state = await env.repository.getState(ROOT.id);
  state.obligations.find(item => item.id === id).mitigationTask = null;
  await env.repository.saveState(state);

  const again = await env.service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(again.created, false);
  assert.equal(again.obligation.mitigationTask.issueKey, 'CHG-101');
  assert.equal(again.obligation.mitigationTask.idempotencyKey, label);
  assert.equal(env.jira.calls.createIssue.length, 1);
});

test('A failed issue link is recorded and retried', async () => {
  const jira = fakeJira({ linkFails: true });
  const { service, overview } = await evaluated({ jira });
  const { id } = validationObligation(overview);

  const first = await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(first.linked, false);
  assert.equal(first.obligation.mitigationTask.linkStatus, 'failed');
  assert.equal(first.obligation.availableActions.retryTaskLink, true);

  jira.linkFails = false;

  const retried = await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(retried.linked, true);
  assert.equal(retried.obligation.mitigationTask.linkStatus, 'linked');
  assert.equal(jira.calls.createIssue.length, 1);
});

test('A concurrent task creation is refused while one is in progress', async () => {
  const { service, overview, repository } = await evaluated();
  const { id } = validationObligation(overview);

  assert.equal(await repository.acquireTaskLock(ROOT.id, id, 'acc-other'), true);

  await rejects(service.createMitigationTask(ADMIN, { obligationId: id, confirm: true }), 'IN_PROGRESS');

  await repository.releaseTaskLock(ROOT.id, id);

  const created = await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });
  assert.equal(created.created, true);
});

test('Assigned owners become the task assignee', async () => {
  const { service, overview, jira } = await evaluated();
  const { id } = validationObligation(overview);

  await service.assignOwner(EDITOR, { obligationId: id, accountId: PEOPLE.reporter.accountId });
  await service.createMitigationTask(ADMIN, { obligationId: id, confirm: true });

  assert.equal(jira.calls.createIssue[0].assignee.accountId, PEOPLE.reporter.accountId);
});


// ---------------------------------------------------------------------
// Policy management
// ---------------------------------------------------------------------

test('Policy changes need an administrator and confirmation, and apply on the next evaluation', async () => {
  const { service } = await evaluated();

  await rejects(service.updatePolicy(EDITOR, { policy: { requireCrossTeamReview: false }, confirm: true }), 'FORBIDDEN');
  await rejects(service.updatePolicy(ADMIN, { policy: { requireCrossTeamReview: false } }), 'CONFIRMATION_REQUIRED');
  await rejects(service.updatePolicy(ADMIN, { policy: { bogus: 1 }, confirm: true }), 'INVALID_POLICY');

  const updated = await service.updatePolicy(ADMIN, { policy: { requireCrossTeamReview: false }, confirm: true });

  assert.equal(updated.policy.source, 'project');
  assert.equal(updated.policy.settings.requireCrossTeamReview, false);
  assert.equal(updated.policy.updatedBy, 'acc-admin');

  const before = await service.getOverview(VIEWER);
  assert.equal(before.lastEvaluation.policyChangedSinceEvaluation, true);

  const after = await service.evaluate(EDITOR, upstream());
  const review = byRule(after, RULES.CROSS_TEAM_REVIEW)[0];

  // Kept for audit, no longer detected.
  assert.equal(review.detection.state, 'no-longer-detected');
});


// ---------------------------------------------------------------------
// Resolver request handler
// ---------------------------------------------------------------------

function requestHandlerSetup({ issue, permissions, snapshot = true } = {}) {
  const env = setup();

  const jira = {
    ...env.jira,
    async getIssue(key) {
      if (issue === 404) return { ok: false, status: 404 };
      return { ok: true, issue: { id: ROOT.id, key, projectId: ROOT.projectId, projectKey: ROOT.projectKey, assigneeAccountId: PEOPLE.assignee.accountId } };
    },
    async getPermissions() {
      if (permissions === null) return null;
      return permissions || { BROWSE_PROJECTS: true, EDIT_ISSUES: true, ADMINISTER_PROJECTS: false, CREATE_ISSUES: true, LINK_ISSUES: true };
    }
  };

  const snapshotRepository = {
    calls: [],
    async getLatest(accountId, issueKey) {
      this.calls.push([accountId, issueKey]);
      return snapshot ? { snapshotId: 'snap-1', snapshot: governanceSnapshot() } : null;
    },
    async get(accountId, issueKey, snapshotId) {
      this.calls.push([accountId, issueKey, snapshotId]);
      return snapshot ? { snapshotId, snapshot: governanceSnapshot() } : null;
    }
  };

  const handler = createGovernanceRequestHandler({
    governanceService: createGovernanceService({ repository: env.repository, jira, logger: QUIET }),
    jira,
    snapshotRepository,
    incidentMemoryHandler: async () => ({ success: true, result: governanceM2() }),
    analyze: () => ({ modules: { M1: governanceM1() } }),
    logger: QUIET
  });

  return { handler, snapshotRepository };
}

function request(payload = {}, { issueKey = ROOT.key, accountId = 'acc-editor' } = {}) {
  return {
    payload,
    context: {
      accountId,
      extension: { issue: issueKey ? { key: issueKey } : undefined }
    }
  };
}

test('Every governance resolver is defined', () => {
  const { handler } = requestHandlerSetup();

  for (const name of [
    'getGovernanceOverview', 'getGovernanceObligations', 'evaluateGovernance', 'getGovernanceObligation',
    'assignGovernanceOwner', 'updateGovernanceStatus', 'submitGovernanceEvidence', 'verifyGovernanceEvidence',
    'acknowledgeGovernanceFinding', 'waiveGovernanceObligation', 'createMitigationTask', 'refreshGovernance'
  ]) {
    assert.ok(handler.operations.includes(name), name);
  }
});

test('Requests need an issue context and an authenticated account', async () => {
  const { handler } = requestHandlerSetup();
  const overview = handler.handlerFor('getGovernanceOverview');

  assert.equal((await overview(request({}, { issueKey: null }))).error.code, 'ISSUE_CONTEXT_UNAVAILABLE');
  assert.equal((await overview(request({}, { issueKey: 'not-a-key' }))).error.code, 'ISSUE_CONTEXT_UNAVAILABLE');
  assert.equal((await overview(request({}, { accountId: '' }))).error.code, 'AUTHENTICATION_REQUIRED');
  assert.equal((await overview({ payload: [], context: request().context })).error.code, 'INVALID_REQUEST');
});

test('Inaccessible issues and failed permission checks are refused', async () => {
  const hidden = requestHandlerSetup({ issue: 404 }).handler.handlerFor('getGovernanceOverview');
  assert.equal((await hidden(request())).error.code, 'ISSUE_ACCESS_UNAVAILABLE');

  const unknown = requestHandlerSetup({ permissions: null }).handler.handlerFor('getGovernanceOverview');
  assert.equal((await unknown(request())).error.code, 'AUTHORIZATION_CHECK_FAILED');

  const noBrowse = requestHandlerSetup({ permissions: { BROWSE_PROJECTS: false } }).handler.handlerFor('getGovernanceOverview');
  assert.equal((await noBrowse(request())).error.code, 'ISSUE_ACCESS_UNAVAILABLE');
});

test('The issue and account come from the Forge context, never the payload', async () => {
  const { handler, snapshotRepository } = requestHandlerSetup();

  const response = await handler.handlerFor('evaluateGovernance')(
    request({ issueKey: 'OTHER-1', accountId: 'acc-attacker', issueId: '1' })
  );

  assert.equal(response.success, true);
  assert.equal(response.issueKey, ROOT.key);
  assert.deepEqual(snapshotRepository.calls[0], ['acc-editor', ROOT.key]);
  assert.equal(response.lastEvaluation.evaluatedBy, 'acc-editor');
});

test('Evaluating needs a context snapshot and validates snapshot IDs', async () => {
  const missing = requestHandlerSetup({ snapshot: false }).handler.handlerFor('evaluateGovernance');
  assert.equal((await missing(request())).error.code, 'SNAPSHOT_UNAVAILABLE');

  const { handler } = requestHandlerSetup();
  assert.equal((await handler.handlerFor('refreshGovernance')(request({ snapshotId: '../../x' }))).error.code, 'INVALID_SNAPSHOT_ID');
});

test('Permission failures and unexpected errors return safe messages', async () => {
  const { handler } = requestHandlerSetup();

  await handler.handlerFor('evaluateGovernance')(request());

  // ADMINISTER_PROJECTS is false in this setup.
  const waive = await handler.handlerFor('waiveGovernanceObligation')(
    request({ obligationId: 'm3:x:y-0000000000', reason: 'A long enough reason here.', confirm: true })
  );

  assert.equal(waive.success, false);
  assert.equal(waive.error.code, 'FORBIDDEN');

  const broken = createGovernanceRequestHandler({
    governanceService: { getOverview: async () => { throw new Error('KVS internal: secret detail'); } },
    jira: {
      async getIssue(key) { return { ok: true, issue: { id: ROOT.id, key, projectId: ROOT.projectId } }; },
      async getPermissions() { return { BROWSE_PROJECTS: true }; }
    },
    snapshotRepository: {},
    incidentMemoryHandler: async () => null,
    logger: QUIET
  });

  const response = await broken.handlerFor('getGovernanceOverview')(request());

  assert.equal(response.error.code, 'GOVERNANCE_FAILED');
  assert.ok(!JSON.stringify(response).includes('secret'));
});

test('A missing incident memory result does not block evaluation', async () => {
  const env = setup();

  const handler = createGovernanceRequestHandler({
    governanceService: env.service,
    jira: {
      async getIssue(key) { return { ok: true, issue: { id: ROOT.id, key, projectId: ROOT.projectId, projectKey: ROOT.projectKey } }; },
      async getPermissions() { return { BROWSE_PROJECTS: true, EDIT_ISSUES: true }; }
    },
    snapshotRepository: { async getLatest() { return { snapshotId: 'snap-1', snapshot: governanceSnapshot() }; } },
    incidentMemoryHandler: async () => ({ success: false, error: { code: 'X', message: 'down' } }),
    analyze: () => ({ modules: { M1: governanceM1() } }),
    logger: QUIET
  });

  const response = await handler.handlerFor('evaluateGovernance')(request());

  assert.equal(response.success, true);
  assert.ok(response.lastEvaluation.limitations.some(item => item.code === 'INCIDENT_MEMORY_UNAVAILABLE'));
  assert.equal(response.lastEvaluation.upstream.M2, 'unavailable');
});

test('Governance preview evaluates requirements for a browse-only user without saving state', async () => {
  const { service, repository, storage } = setup();
  const before = structuredClone(storage.map);
  const result = await service.previewModuleResult(VIEWER, upstream());
  assert.equal(result.module, 'M3');
  assert.equal(result.metadata.preview, true);
  assert.equal(result.metadata.stateful, false);
  assert.ok(result.summary.total > 0);
  assert.equal(await repository.getState(ROOT.id), null);
  assert.deepEqual(storage.map, before);
});

test('Governance preview keeps saved ownership and does not change the saved revision', async () => {
  const { service, overview, repository, storage } = await evaluated();
  const item = byRule(overview, RULES.CROSS_TEAM_REVIEW)[0];
  assert.ok(item);
  const before = structuredClone(storage.map);
  const result = await service.previewModuleResult(VIEWER, {...upstream(), snapshotId: 'new-snapshot'});
  assert.equal(result.snapshotId, 'new-snapshot');
  assert.equal(result.metadata.stateful, true);
  assert.equal(result.metadata.preview, true);
  assert.ok(result.data.obligations.some(obligation => obligation.id === item.id));
  assert.deepEqual(storage.map, before);
  assert.equal((await repository.getState(ROOT.id)).revision, overview.revision);
});

test('Governance preview redacts inaccessible obligations and reports partial coverage', async () => {
  const { repository } = await evaluated();
  const restricted = createGovernanceService({
    repository,
    jira: fakeJira({ visibleIssues: {}, visiblePages: [] }),
    logger: QUIET
  });
  const result = await restricted.previewModuleResult(VIEWER, upstream());
  assert.equal(result.status, 'partial');
  assert.ok(result.limitations.some(item => item.code === 'RESTRICTED_GOVERNANCE_EVIDENCE'));
  assert.ok(!JSON.stringify(result.data.obligations).includes('DEP-1'));
});

test('Governance preview refuses a user without browse access', async () => {
  const { service } = setup();
  await assert.rejects(service.previewModuleResult(ctxFor('no-access', {}), upstream()), {code: 'FORBIDDEN'});
});

test('Governance preview rejects another issue snapshot', async () => {
  const { service } = setup();
  const snapshot = governanceSnapshot();
  snapshot.context.jira.issue.id = 'unrelated';
  await assert.rejects(service.previewModuleResult(VIEWER, upstream({snapshot})), {code: 'CONTEXT_IDENTITY_MISMATCH'});
});

test('Governance preview handler uses trusted issue context and is read only', async () => {
  const { handler, snapshotRepository } = requestHandlerSetup({ permissions: { BROWSE_PROJECTS: true } });
  const response = await handler.handlerFor('previewGovernance')(request({issueKey: 'OTHER-1', accountId: 'attacker'}));
  assert.equal(response.success, true);
  assert.equal(response.result.metadata.preview, true);
  assert.deepEqual(snapshotRepository.calls[0], ['acc-editor', ROOT.key]);
});
