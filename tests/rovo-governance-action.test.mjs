import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGovernanceAction } from '../src/rovo/services/governance-action.service.js';

const cloudId = '4a175c33-1fd8-4df6-89fd-af3ec882d4ad';
const payload = {issueKey: 'CL-1', context: {cloudId}};
const context = {principal: {accountId: 'viewer'}, installation: {contexts: [{cloudId}]}};
const snapshot = {context: {jira: {issue: {id: '100', key: 'CL-1'}}},
  validation: {status: 'valid', graphIntegrity: 'passed'}};
const stored = {snapshotId: 'snap-1', snapshot, createdAt: new Date().toISOString()};
const result = {module: 'M3', status: 'completed', snapshotId: 'snap-1',
  metadata: {preview: true}, summary: {total: 0}, data: {obligations: []}, evidence: [], limitations: []};
const quiet = {error() {}, warn() {}};
function setup({authorization, storedSnapshot = stored, moduleResult = result, maxResponseBytes, requestHandler} = {}) {
  const calls = [];
  const action = createGovernanceAction({
    authorizationService: {
      normalizeIssueKey: key => /^CL-\d+$/.test(key || '') ? key : null,
      authorizeIssue: async (key, ctx) => authorization || (ctx?.principal?.accountId === 'viewer'
        ? {authorized: true, accountId: 'viewer', issueKey: key, issueId: '100'}
        : {authorized: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.'})
    },
    snapshotRepository: {
      getLatest: async () => storedSnapshot,
      save: async () => ({snapshotId: 'snap-1', createdAt: new Date().toISOString()})
    },
    contextDiscoveryService: {discover: async () => {calls.push('discover'); return snapshot;}},
    requestHandler: requestHandler || (async request => {calls.push(request);return {success: true, result: moduleResult};}),
    logger: quiet,
    maxResponseBytes
  });
  return {action, calls};
}
test('Rovo governance reuses a valid recent snapshot and distinguishes zero identified obligations', async () => {
  const {action, calls} = setup();
  const response = await action({...payload, accountId: 'attacker'}, context);
  assert.equal(response.success, true);
  assert.equal(response.governance.summary.total, 0);
  assert.match(response.governance.interpretation, /not proof/);
  assert.equal(calls[0].context.accountId, 'viewer');
  assert.equal(calls[0].context.cloudId, cloudId);
  assert.equal(calls[0].payload.snapshotId, 'snap-1');
  assert.equal(calls.length, 1);
});
test('Rovo governance reports partial findings and accessible evidence', async () => {
  const {action} = setup({moduleResult: {...result, status: 'partial',
    summary: {total: 1}, data: {obligations: [{id: 'ob-1', title: 'Required test', lifecycleStatus: 'REQUIRED', severity: 'high'}]},
    limitations: [{message: 'Some sources unavailable'}]}});
  const response = await action(payload, context);
  assert.equal(response.status, 'partial');
  assert.equal(response.governance.obligations[0].status, 'REQUIRED');
  assert.deepEqual(response.governance.limitations, ['Some sources unavailable']);
});
test('Rovo governance exposes user-facing references, not internal evidence IDs', async () => {
  const { action } = setup({
    moduleResult: {
      ...result,
      summary: { total: 1 },
      data: {
        obligations: [{
          id: 'ob-1',
          title: 'Required test',
          lifecycleStatus: 'REQUIRED',
          severity: 'high',
          evidenceRefs: ['M2:evidence:issue:PAY-77', 'issue:PAY-78', 'document:confluence:123']
        }]
      }
    }
  });
  const response = await action(payload, context);
  assert.deepEqual(
    response.governance.obligations[0].evidenceReferences,
    ['PAY-77', 'PAY-78']
  );
  assert.doesNotMatch(JSON.stringify(response), /M2:evidence|document:confluence/);
});


test('Rovo governance denies inaccessible issues before reading snapshots or obligations', async () => {
  const {action, calls} = setup({authorization: {authorized: false, code: 'ISSUE_ACCESS_UNAVAILABLE', message: 'Not accessible'}});
  assert.equal((await action(payload, context)).error.code, 'ISSUE_ACCESS_UNAVAILABLE');
  assert.equal(calls.length, 0);
});
test('Rovo governance rejects mismatched cloud and invalid snapshot identity', async () => {
  const {action} = setup();
  assert.equal((await action(payload, {...context, installation: {contexts: [{cloudId: 'other'}]}})).error.code, 'CLOUD_CONTEXT_MISMATCH');
  const invalid = setup({storedSnapshot: {...stored, snapshot: {...snapshot, context: {jira: {issue: {id: '101'}}}}}});
  assert.equal((await invalid.action(payload, context)).error.code, 'CONTEXT_VALIDATION_FAILED');
});
test('Rovo governance refreshes stale snapshots instead of using stale data', async () => {
  const {action, calls} = setup({storedSnapshot: {...stored, createdAt: '2020-01-01T00:00:00Z'}});
  assert.equal((await action(payload, context)).success, true);
  assert.equal(calls[0], 'discover');
});
test('Rovo governance fails closed if the handler did not return a current M3 result', async () => {
  const {action} = setup({moduleResult: {...result, snapshotId: 'wrong'}});
  assert.equal((await action(payload, context)).error.code, 'GOVERNANCE_UNAVAILABLE');
});
test('Rovo governance refuses oversized responses', async () => {
  const {action} = setup({maxResponseBytes: 5});
  assert.equal((await action(payload, context)).error.code, 'RESPONSE_SIZE_LIMIT');
});
test('Rovo registers a read-only governance action and no obsolete availability claims', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url),'utf8').replace(/\r\n/g, '\n');
  const prompt = readFileSync(new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url),'utf8').replace(/\r\n/g, '\n');
  assert.match(manifest, /- analyze-governance\n/);
  assert.match(manifest, /key: analyze-governance\n[\s\S]*?function: rovo-govern-handler\n\s+actionVerb: GET/);
  const description = manifest.match(/key: analyze-governance[\s\S]*?description: >\n([\s\S]*?)\n\s+inputs:/)[1].replace(/\s+/g, ' ').trim();
  assert.ok(description.length <= 255);
  assert.match(prompt, /Action: analyze-governance/);
  assert.doesNotMatch(prompt, /M3 has no Rovo action|M3 Change Governance is not yet available/);
});
