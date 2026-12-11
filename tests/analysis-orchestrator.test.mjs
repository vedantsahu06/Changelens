import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runAnalysis,
  resolveSnapshotId
} from '../src/orchestrator/analysis.orchestrator.js';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import { buildFixtureSnapshot } from './fixtures/blast-radius.fixture.mjs';


const ANALYTICAL_AND_WORKFLOW = ['M1', 'M2', 'M3', 'M4', 'M5', 'S1', 'S2', 'S3'];


test('Runs M1 and reports unimplemented modules honestly', () => {
  const analysis = runAnalysis(buildFixtureSnapshot());

  assert.deepEqual(Object.keys(analysis.modules), ANALYTICAL_AND_WORKFLOW);

  assert.equal(analysis.modules.M1.status, 'completed');

  for (const id of ANALYTICAL_AND_WORKFLOW.slice(1)) {
    const result = analysis.modules[id];

    assert.equal(result.status, 'not_implemented', id);
    assert.deepEqual(result.findings, []);
  }

  for (const result of Object.values(analysis.modules)) {
    assert.equal(validateModuleResult(result).valid, true);
    assert.equal(result.snapshotId, analysis.snapshotId);
  }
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
