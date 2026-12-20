/**
 * M0 panel request handler: trusted context, fail-closed validation and
 * safe error conversion.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createContextRequestHandler } from '../src/resolvers/context-request.service.js';


const QUIET = { warn() {}, error() {}, log() {} };


function snapshot(overrides = {}) {
  return {
    schemaVersion: '1.0.0',
    issueKey: 'CL-1',
    context: { jira: { issue: { id: '10001', key: 'CL-1' } } },
    validation: { status: 'valid', graphIntegrity: 'passed' },
    warnings: [],
    ...overrides
  };
}


function request(overrides = {}) {
  return {
    payload: { issueKey: 'OTHER-9', accountId: 'attacker' },
    context: {
      accountId: 'account-1',
      cloudId: 'cloud-123',
      extension: { issue: { key: 'CL-1' } }
    },
    ...overrides
  };
}


function setup({ discovered = snapshot(), save, analyze } = {}) {
  const calls = { discover: [], save: [], analyze: [] };

  const handler = createContextRequestHandler({
    contextDiscoveryService: {
      async discover(issueKey, cloudId) {
        calls.discover.push([issueKey, cloudId]);
        if (discovered instanceof Error) throw discovered;
        return structuredClone(discovered);
      }
    },
    snapshotRepository: {
      async save(value, accountId) {
        calls.save.push(accountId);
        if (save) return save(value, accountId);
        return { status: 'persisted', snapshotId: 'snap-1' };
      }
    },
    analyze: analyze || ((value, options) => {
      calls.analyze.push(options.modules);
      return { schemaVersion: '1.0.0', modules: { M1: { status: 'completed' } } };
    }),
    logger: QUIET
  });

  return { handler, calls };
}


test('Uses the trusted issue, cloud and account context for discovery and storage', async () => {
  const { handler, calls } = setup();

  const result = await handler(request());

  assert.deepEqual(calls.discover, [['CL-1', 'cloud-123']]);
  assert.deepEqual(calls.save, ['account-1']);
  assert.deepEqual(calls.analyze, [['M1']]);
  assert.equal(result.persistence.snapshotId, 'snap-1');
  assert.equal(result.analysis.modules.M1.status, 'completed');
});


test('Rejects missing or malformed issue and account context before discovery', async () => {
  const { handler, calls } = setup();

  await assert.rejects(
    handler(request({ context: { accountId: 'account-1', extension: { issue: { key: '../CL-1' } } } })),
    /Jira issue context unavailable/
  );

  await assert.rejects(
    handler(request({ context: { cloudId: 'cloud-123', extension: { issue: { key: 'CL-1' } } } })),
    /Authenticated account context unavailable/
  );

  assert.equal(calls.discover.length, 0);
  assert.equal(calls.save.length, 0);
});


test('Repository association lookup is scoped by the trusted account and cloud', async () => {
  const calls = [];
  const handler = createContextRequestHandler({
    contextDiscoveryService: {
      async discover(issueKey, cloudId, options) {
        calls.push({ issueKey, cloudId, options });
        return snapshot();
      }
    },
    snapshotRepository: {
      async save() { return { status: 'persisted', snapshotId: 'snap-1' }; }
    },
    repositoryAssociationRepository: {
      async list(issueKey, owner) {
        calls.push({ associationIssue: issueKey, owner });
        return [{ issueKey, workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }];
      }
    },
    analyze: () => ({ schemaVersion: '1.0.0', modules: {} }),
    logger: QUIET
  });

  await handler(request());

  const lookup = calls.find(item => item.associationIssue);
  assert.equal(lookup.associationIssue, 'CL-1');
  assert.equal(lookup.owner.accountId, 'account-1');
  assert.equal(lookup.owner.cloudId, 'cloud-123');
  assert.equal(calls.find(item => item.options).options.userAssociations.length, 1);
});


test('Discovery failures become a safe message without internal details', async () => {
  const secret = 'Jira issue retrieval failed: 403 secret backend detail';
  const { handler } = setup({ discovered: new Error(secret) });

  await assert.rejects(
    handler(request()),
    error => {
      assert.equal(error.message, 'Engineering context could not be collected for this issue.');
      assert.doesNotMatch(error.message, /403|secret|Jira/);
      return true;
    }
  );
});


test('Storage failures keep the context usable and hide storage details', async () => {
  const { handler } = setup({
    save: async () => {
      throw new Error('KVS internal: secret storage detail');
    }
  });

  const result = await handler(request());

  assert.equal(result.persistence.status, 'failed');
  assert.equal(result.persistence.error, undefined);
  assert.ok(result.analysis);

  const warning = result.warnings.find(item => item.code === 'SNAPSHOT_STORAGE_FAILED');
  assert.ok(warning);
  assert.equal(warning.message, 'The context snapshot could not be stored.');
  assert.doesNotMatch(JSON.stringify(result), /KVS internal|secret storage/);
});


test('Invalid snapshots are not persisted', async () => {
  const { handler, calls } = setup({
    discovered: snapshot({ validation: { status: 'invalid', graphIntegrity: 'failed' } })
  });

  const result = await handler(request());

  assert.equal(calls.save.length, 0);
  assert.equal(result.persistence.status, 'failed');
  assert.ok(result.warnings.some(item => item.code === 'SNAPSHOT_STORAGE_FAILED'));
});


test('Analysis failures keep context discovery available and hide internal errors', async () => {
  const { handler } = setup({
    analyze: () => {
      throw new Error('secret analyser stack');
    }
  });

  const result = await handler(request());

  assert.equal(result.persistence.snapshotId, 'snap-1');
  assert.equal(result.analysis.status, 'failed');
  assert.deepEqual(result.analysis.modules, {});
  assert.ok(result.warnings.some(item => item.code === 'ANALYSIS_FAILED'));
  assert.doesNotMatch(JSON.stringify(result), /secret analyser stack/);
});
