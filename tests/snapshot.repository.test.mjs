import test from 'node:test';
import assert from 'node:assert/strict';

import {
  gzipSync
} from 'node:zlib';

import {
  SnapshotRepository
} from '../src/modules/context-discovery/repositories/snapshot.repository.js';


class MockStorage {

  constructor() {
    this.records = new Map();
  }

  async set(key, value, options = {}) {

    if (
      options.keyPolicy === 'FAIL_IF_EXISTS' &&
      this.records.has(key)
    ) {
      throw new Error('Key already exists');
    }

    this.records.set(
      key,
      structuredClone(value)
    );
  }

  async get(key) {

    const value = this.records.get(key);

    return value === undefined
      ? undefined
      : structuredClone(value);
  }
}


function setup() {

  const storage = new MockStorage();

  const repository =
    new SnapshotRepository({ storage });

  return { storage, repository };
}


function createSnapshot(issueKey = 'TEST-1') {

  return {
    schemaVersion: '1.0.0',

    context: {
      jira: {
        issue: {
          key: issueKey,
          summary: 'Test engineering change'
        }
      }
    },

    graph: {
      nodes: [],
      edges: [],

      statistics: {
        nodeCount: 0,
        edgeCount: 0
      }
    }
  };
}


// 1. Snapshot persistence and restoration.

test('Saves and restores a snapshot', async () => {

  const { repository } = setup();

  const snapshot = createSnapshot();

  const saved = await repository.save(
    snapshot,
    'user-a'
  );

  const restored = await repository.get(
    'user-a',
    'TEST-1',
    saved.snapshotId
  );

  assert.equal(saved.status, 'persisted');

  assert.deepEqual(
    restored.snapshot,
    snapshot
  );
});


// 2. User-level isolation.

test('Prevents cross-user snapshot retrieval', async () => {

  const { repository } = setup();

  const saved = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const restored = await repository.get(
    'user-b',
    'TEST-1',
    saved.snapshotId
  );

  assert.equal(restored, null);
});


// 3. Issue-level isolation.

test('Prevents cross-issue snapshot retrieval', async () => {

  const { repository } = setup();

  const saved = await repository.save(
    createSnapshot('TEST-1'),
    'user-a'
  );

  const restored = await repository.get(
    'user-a',
    'TEST-2',
    saved.snapshotId
  );

  assert.equal(restored, null);
});


// 4. Version independence.

test('Creates independent snapshot versions', async () => {

  const { repository } = setup();

  const first = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const second = await repository.save(
    createSnapshot(),
    'user-a'
  );

  assert.notEqual(
    first.snapshotId,
    second.snapshotId
  );

  assert.ok(
    await repository.get(
      'user-a',
      'TEST-1',
      first.snapshotId
    )
  );

  assert.ok(
    await repository.get(
      'user-a',
      'TEST-1',
      second.snapshotId
    )
  );
});


// 5. Latest snapshot retrieval.

test('Returns the latest snapshot version', async () => {

  const { repository } = setup();

  await repository.save(
    createSnapshot(),
    'user-a'
  );

  const latest = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const restored =
    await repository.getLatest(
      'user-a',
      'TEST-1'
    );

  assert.equal(
    restored.snapshotId,
    latest.snapshotId
  );
});


// 6. Latest pointer isolation.

test('Isolates latest snapshot pointers by user', async () => {

  const { repository } = setup();

  await repository.save(
    createSnapshot(),
    'user-a'
  );

  const restored =
    await repository.getLatest(
      'user-b',
      'TEST-1'
    );

  assert.equal(restored, null);
});


// 7. Expired snapshot rejection.

test('Rejects expired snapshots', async () => {

  const {
    repository,
    storage
  } = setup();

  const saved = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const key = repository.getSnapshotKey(
    'user-a',
    'TEST-1',
    saved.snapshotId
  );

  const record = await storage.get(key);

  record.expiresAt =
    new Date(Date.now() - 1000).toISOString();

  await storage.set(key, record);

  const restored = await repository.get(
    'user-a',
    'TEST-1',
    saved.snapshotId
  );

  assert.equal(restored, null);
});


// 8. Payload integrity validation.

test('Rejects modified snapshot payloads', async () => {

  const {
    repository,
    storage
  } = setup();

  const saved = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const key = repository.getSnapshotKey(
    'user-a',
    'TEST-1',
    saved.snapshotId
  );

  const record = await storage.get(key);

  record.payload = gzipSync(
    Buffer.from(
      JSON.stringify({
        modified: true
      }),
      'utf8'
    )
  ).toString('base64');

  await storage.set(key, record);

  await assert.rejects(
    repository.get(
      'user-a',
      'TEST-1',
      saved.snapshotId
    ),
    /integrity verification failed/i
  );
});


// 9. Stored ownership validation.

test('Rejects mismatched stored ownership', async () => {

  const {
    repository,
    storage
  } = setup();

  const saved = await repository.save(
    createSnapshot(),
    'user-a'
  );

  const key = repository.getSnapshotKey(
    'user-a',
    'TEST-1',
    saved.snapshotId
  );

  const record = await storage.get(key);

  record.accountId = 'user-b';

  await storage.set(key, record);

  await assert.rejects(
    repository.get(
      'user-a',
      'TEST-1',
      saved.snapshotId
    ),
    /scope mismatch/i
  );
});


// 10. Missing authentication context.

test('Rejects storage without authenticated user', async () => {

  const { repository } = setup();

  await assert.rejects(
    repository.save(
      createSnapshot(),
      null
    ),
    /requires user and issue context/i
  );
});


// 11. Missing snapshot.

test('Handles nonexistent snapshots safely', async () => {

  const { repository } = setup();

  const restored = await repository.get(
    'user-a',
    'TEST-1',
    'nonexistent-snapshot'
  );

  assert.equal(restored, null);
});


// 12. Missing latest pointer.

test('Handles missing latest snapshot safely', async () => {

  const { repository } = setup();

  const restored =
    await repository.getLatest(
      'user-a',
      'TEST-1'
    );

  assert.equal(restored, null);
});