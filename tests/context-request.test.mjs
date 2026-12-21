/**
 * M0 panel request handler: trusted context, fail-closed validation and
 * safe error conversion.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createContextRequestHandler,
  createLatestContextHandler
} from '../src/resolvers/context-request.service.js';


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


test('Latest-context handler returns a fresh persisted snapshot with analysis and trusted scope', async () => {
  const calls = { sanitize: [], analyze: [] };
  const storedSnapshot = snapshot({
    persistence: undefined,
    context: {
      jira: { issue: { id: '10001', key: 'CL-1' } },
      codeContext: { status: 'collected', repositories: [{ id: 'repo-1' }] }
    }
  });
  const handler = createLatestContextHandler({
    snapshotRepository: {
      async getLatest(accountId, issueKey) {
        calls.getLatest = [accountId, issueKey];
        return {
          snapshot: storedSnapshot,
          snapshotId: 'snap-cached',
          createdAt: new Date(Date.now() - 60 * 1000).toISOString(),
          expiresAt: new Date(Date.now() + 86400000).toISOString()
        };
      }
    },
    sanitizeSnapshotForRequest: async (value, identity) => {
      calls.sanitize.push(identity);
      return value;
    },
    analyze: (value, options) => {
      calls.analyze.push(options.modules);
      return { schemaVersion: '1.0.0', modules: { M1: { status: 'completed' } } };
    },
    logger: QUIET
  });

  const result = await handler(request());

  assert.deepEqual(calls.getLatest, ['account-1', 'CL-1']);
  assert.deepEqual(calls.sanitize[0], { accountId: 'account-1', cloudId: 'cloud-123' });
  assert.deepEqual(calls.analyze, [['M1']]);
  assert.equal(result.persistence.status, 'persisted');
  assert.equal(result.persistence.snapshotId, 'snap-cached');
  assert.equal(result.contextMode, 'reused-recent-snapshot');
  assert.equal(result.analysis.modules.M1.status, 'completed');
});


test('Latest-context handler skips missing, stale, mismatched and invalid snapshots', async () => {
  const now = Date.now();
  const cases = [
    [null, 'NO_RECENT_SNAPSHOT'],
    [{
      snapshot: snapshot(),
      snapshotId: 'old',
      createdAt: new Date(now - 10 * 60 * 1000).toISOString()
    }, 'SNAPSHOT_STALE'],
    [{
      snapshot: snapshot({ context: { jira: { issue: { id: '1', key: 'OTHER-1' } } } }),
      snapshotId: 'wrong-issue',
      createdAt: new Date(now - 1000).toISOString()
    }, 'SNAPSHOT_NOT_USABLE'],
    [{
      snapshot: snapshot({ validation: { status: 'invalid', graphIntegrity: 'failed' } }),
      snapshotId: 'invalid',
      createdAt: new Date(now - 1000).toISOString()
    }, 'SNAPSHOT_NOT_USABLE']
  ];

  for (const [stored, reason] of cases) {
    const handler = createLatestContextHandler({
      snapshotRepository: { async getLatest() { return stored; } },
      analyze: () => { throw new Error('must not analyze unusable snapshot'); },
      logger: QUIET
    });
    const result = await handler(request());
    assert.equal(result.success, true);
    assert.equal(result.available, false);
    assert.equal(result.reason, reason);
  }
});


test('Latest-context handler fails closed on code evidence if revalidation throws', async () => {
  const storedSnapshot = snapshot({
    context: {
      jira: { issue: { id: '10001', key: 'CL-1' } },
      codeContext: { status: 'collected', repositories: [{ id: 'repo-1' }] }
    },
    sources: {
      bitbucket: { status: 'collected', provider: 'bitbucket', reasonCode: null }
    }
  });
  const handler = createLatestContextHandler({
    snapshotRepository: {
      async getLatest() {
        return {
          snapshot: storedSnapshot,
          snapshotId: 'snap-cached',
          createdAt: new Date().toISOString()
        };
      }
    },
    sanitizeSnapshotForRequest: async () => { throw new Error('provider failure'); },
    analyze: () => ({ schemaVersion: '1.0.0', modules: {} }),
    logger: QUIET
  });

  const result = await handler(request());
  assert.equal(result.context.codeContext, null);
  assert.equal(result.sources.bitbucket.status, 'unavailable');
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
