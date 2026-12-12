import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeSnapshotStatus } from '../src/modules/context-discovery/models/context-snapshot.js';

test('snapshot is collected only when every integrated source is collected', () => {
  assert.equal(summarizeSnapshotStatus({
    sources: {
      jira: { status: 'collected' },
      confluence: { status: 'collected' },
      bitbucket: { status: 'not_integrated' }
    },
    validation: { status: 'valid' }
  }), 'collected');
});

test('any partial, failed or unavailable source makes the snapshot partial', () => {
  for (const status of ['partial', 'failed', 'unavailable', 'not-collected', undefined]) {
    assert.equal(summarizeSnapshotStatus({
      sources: { jira: { status: 'collected' }, confluence: { status } },
      validation: { status: 'valid' }
    }), 'partial', String(status));
  }
});

test('an invalid graph keeps the snapshot partial', () => {
  assert.equal(summarizeSnapshotStatus({
    sources: { jira: { status: 'collected' } },
    validation: { status: 'invalid' }
  }), 'partial');
});

test('a snapshot without sources is partial', () => {
  assert.equal(summarizeSnapshotStatus({ sources: {} }), 'partial');
});
