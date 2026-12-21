import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runAnalysis,
  resolveSnapshotId,
  resolveExecutionOrder
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import { buildFixtureSnapshot } from './fixtures/blast-radius.fixture.mjs';

import {
  createSnapshot as createIncidentMemorySnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const ANALYTICAL_AND_WORKFLOW = ['M1', 'M2', 'M3', 'M4', 'M5', 'S1', 'S2', 'S3'];


test('Runs M1, M2, M3, M4 and M5 and reports the other modules honestly', () => {
  const analysis = runAnalysis(buildFixtureSnapshot());

  // Every module is reported once (S1 runs before M5, which uses it
  // optionally, so the order differs from the registry order).
  assert.deepEqual(Object.keys(analysis.modules).sort(), [...ANALYTICAL_AND_WORKFLOW].sort());

  assert.equal(analysis.modules.M1.status, 'completed');
  assert.ok(['completed', 'partial'].includes(analysis.modules.M2.status));

  // M3 runs statelessly (default policy) and M4 uses it.
  assert.ok(['completed', 'partial'].includes(analysis.modules.M3.status));
  assert.equal(analysis.modules.M3.metadata.stateful, false);
  assert.ok(['completed', 'partial'].includes(analysis.modules.M4.status));
  assert.equal(analysis.modules.M4.data.inputs.M3.used, true);
  assert.ok(
    !analysis.modules.M4.limitations.some(item => item.code === 'GOVERNANCE_UNAVAILABLE')
  );

  // M5 runs after M4 and also uses the (optional) M3 governance result.
  assert.ok(['completed', 'partial'].includes(analysis.modules.M5.status));
  assert.equal(analysis.modules.M5.data.inputs.M3.used, true);
  assert.ok(
    !analysis.modules.M5.limitations.some(item => item.code === 'GOVERNANCE_UNAVAILABLE')
  );

  // Workflow modules need human-approved prerequisites.
  for (const id of ['S1', 'S2', 'S3']) {
    assert.equal(analysis.modules[id].status, 'not_executed', id);
    assert.equal(analysis.modules[id].limitations[0].code, 'PREREQUISITES_REQUIRED');
  }

  for (const result of Object.values(analysis.modules)) {
    assert.equal(validateModuleResult(result).valid, true);
    assert.equal(result.snapshotId, analysis.snapshotId);
  }
});

test('Runs only the requested modules and their dependencies', () => {
  const analysis = runAnalysis(buildFixtureSnapshot(), { modules: ['M1'] });

  assert.deepEqual(Object.keys(analysis.modules), ['M1']);
  assert.equal(analysis.modules.M1.status, 'completed');
});

test('Derives execution order from the module registry', () => {
  assert.deepEqual(resolveExecutionOrder(['M3']), ['M0', 'M1', 'M2', 'M3']);
});

test('Rejects circular module dependencies', () => {
  assert.throws(
    () => resolveExecutionOrder(['A'], {
      A: { dependencies: ['B'] },
      B: { dependencies: ['A'] }
    }),
    /Circular/
  );
});

test('Runs M2 Incident Memory through the orchestrator', () => {
  const analysis = runAnalysis(
    createIncidentMemorySnapshot({
      persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID }
    }),
    { modules: ['M2'] }
  );

  assert.deepEqual(Object.keys(analysis.modules), ['M2']);
  assert.equal(analysis.modules.M2.status, 'completed');
  assert.equal(analysis.modules.M2.snapshotId, TEST_SNAPSHOT_ID);
});

test('Uses the persisted snapshot ID when storage succeeded', () => {
  const analysis = runAnalysis(buildFixtureSnapshot());

  assert.equal(analysis.snapshotId, 'snapshot-001');
  assert.equal(analysis.snapshotPersisted, true);
  assert.equal(analysis.modules.M1.metadata.snapshotPersisted, true);
});

test('Falls back to a deterministic content hash when storage failed', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.persistence = { status: 'failed', error: 'quota' };
  });

  const first = resolveSnapshotId(snapshot);
  const second = resolveSnapshotId(snapshot);

  assert.equal(first.persisted, false);
  assert.match(first.snapshotId, /^unpersisted:[0-9a-f]{32}$/);
  assert.equal(first.snapshotId, second.snapshotId);

  const other = buildFixtureSnapshot(raw => {
    raw.persistence = { status: 'failed' };
    raw.context.jira.issue.summary = 'Different content';
  });

  assert.notEqual(resolveSnapshotId(other).snapshotId, first.snapshotId);

  const analysis = runAnalysis(snapshot);

  assert.equal(analysis.snapshotPersisted, false);
  assert.equal(analysis.modules.M1.status, 'completed');
  assert.equal(analysis.modules.M1.metadata.snapshotPersisted, false);
});

test('Does not analyse an invalid snapshot', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.validation = { status: 'invalid' };
  });

  const analysis = runAnalysis(snapshot);

  assert.equal(analysis.modules.M1.status, 'not_executed');
  assert.equal(analysis.modules.M1.limitations[0].code, 'SNAPSHOT_INVALID');
});

test('Isolates module failures and skips modules whose dependencies failed', () => {
  const stub = module => ({ snapshotId }) =>
    createModuleResult({ module, snapshotId, status: 'completed' });

  const analysis = runAnalysis(buildFixtureSnapshot(), {
    analyzers: {
      M1: () => {
        throw new Error('boom');
      },
      M2: stub('M2'),
      M3: stub('M3')
    }
  });

  assert.equal(analysis.modules.M1.status, 'failed');
  assert.equal(analysis.modules.M1.limitations[0].message, 'boom');

  // M2 depends only on M0, so it still runs.
  assert.equal(analysis.modules.M2.status, 'completed');

  // M3 depends on M1, which failed.
  assert.equal(analysis.modules.M3.status, 'not_executed');
  assert.match(analysis.modules.M3.limitations[0].message, /M1/);
});

test('Rejects analyzer results that break the contract', () => {
  const analysis = runAnalysis(buildFixtureSnapshot(), {
    analyzers: {
      M1: ({ snapshotId }) =>
        createModuleResult({ module: 'M2', snapshotId, status: 'completed' })
    }
  });

  assert.equal(analysis.modules.M1.status, 'failed');
});

test('Rejects analyzer results for another snapshot', () => {
  const analysis = runAnalysis(buildFixtureSnapshot(), {
    analyzers: {
      M1: () =>
        createModuleResult({ module: 'M1', snapshotId: 'another-snapshot', status: 'completed' })
    }
  });

  assert.equal(analysis.modules.M1.status, 'failed');
});

test('Passes dependency results to downstream analyzers', () => {
  let received = null;

  runAnalysis(buildFixtureSnapshot(), {
    analyzers: {
      M1: ({ snapshotId }) =>
        createModuleResult({ module: 'M1', snapshotId, status: 'partial' }),
      M2: ({ snapshotId }) =>
        createModuleResult({ module: 'M2', snapshotId, status: 'completed' }),
      M3: ({ snapshotId, dependencies }) => {
        received = dependencies;
        return createModuleResult({ module: 'M3', snapshotId, status: 'completed' });
      }
    }
  });

  assert.deepEqual(Object.keys(received), ['M1', 'M2']);
  assert.equal(received.M1.status, 'partial');
});

test('Does not modify the context snapshot', () => {
  const snapshot = buildFixtureSnapshot();
  const before = JSON.stringify(snapshot);

  runAnalysis(snapshot);

  assert.equal(JSON.stringify(snapshot), before);
});


test('Optional dependencies run first and are passed on only when usable', () => {
  const registry = {
    M0: { dependencies: [], type: 'foundation' },
    M1: { dependencies: ['M0'], type: 'analytical' },
    M3: { dependencies: ['M0'], type: 'analytical' },
    M4: { dependencies: ['M0', 'M1'], optionalDependencies: ['M3'], type: 'analytical' }
  };

  const ok = id => ({ snapshotId }) =>
    createModuleResult({ module: id, snapshotId, status: 'completed' });

  let received = null;

  const capture = ({ snapshotId, dependencies }) => {
    received = Object.keys(dependencies).sort();
    return createModuleResult({ module: 'M4', snapshotId, status: 'completed' });
  };

  // Optional dependency usable: it runs first and is passed on.
  let analysis = runAnalysis(buildFixtureSnapshot(), {
    registry,
    modules: ['M4'],
    analyzers: { M1: ok('M1'), M3: ok('M3'), M4: capture }
  });

  assert.deepEqual(Object.keys(analysis.modules), ['M1', 'M3', 'M4']);
  assert.deepEqual(received, ['M1', 'M3']);

  // Optional dependency failing: M4 still runs, without it.
  analysis = runAnalysis(buildFixtureSnapshot(), {
    registry,
    modules: ['M4'],
    analyzers: { M1: ok('M1'), M3: () => { throw new Error('down'); }, M4: capture }
  });

  assert.equal(analysis.modules.M3.status, 'failed');
  assert.equal(analysis.modules.M4.status, 'completed');
  assert.deepEqual(received, ['M1']);
});
