import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createModuleResult,
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  getModuleDependencies,
  getModuleDefinition
} from '../src/shared/contracts/module-registry.js';


function createInput(overrides = {}) {

  return {
    module: 'M1',
    snapshotId: 'test-context-snapshot',
    status: 'completed',
    ...overrides
  };

}


test('Creates a valid module result', () => {

  const result =
    createModuleResult(createInput());

  assert.equal(result.module, 'M1');

  assert.equal(
    result.schemaVersion,
    '1.0.0'
  );

  assert.equal(
    validateModuleResult(result).valid,
    true
  );

});


test('Rejects unknown module identifiers', () => {

  assert.throws(() =>

    createModuleResult(
      createInput({ module: 'M99' })
    )

  );

});


test('Rejects invalid execution status', () => {

  assert.throws(() =>

    createModuleResult(
      createInput({ status: 'unknown-status' })
    )

  );

});


test('Rejects missing snapshot identity', () => {

  assert.throws(() =>

    createModuleResult(
      createInput({ snapshotId: null })
    )

  );

});


test('Preserves partial module results', () => {

  const result =
    createModuleResult(createInput({

      status: 'partial',

      limitations: [
        'Incomplete dependency coverage.'
      ]

    }));

  assert.equal(result.status, 'partial');

  assert.equal(result.limitations.length, 1);

});


test('Preserves module-specific data', () => {

  const result =
    createModuleResult(createInput({

      data: {
        impactPaths: ['example-path']
      }

    }));

  assert.deepEqual(
    result.data.impactPaths,
    ['example-path']
  );

});


test('Provides default graph overlay arrays', () => {

  const result =
    createModuleResult(createInput());

  assert.deepEqual(
    result.graphOverlay.highlightedNodeIds,
    []
  );

  assert.deepEqual(
    result.graphOverlay.highlightedEdgeIds,
    []
  );

  assert.deepEqual(
    result.graphOverlay.annotations,
    []
  );

});


test('Rejects malformed graph overlays', () => {

  assert.throws(() =>

    createModuleResult(createInput({

      graphOverlay: {
        highlightedNodeIds: 'invalid'
      }

    }))

  );

});


test('Accepts a structured engineering finding', () => {

  const result =
    createModuleResult(createInput({

      findings: [

        {
          id: 'M1:finding-1',

          title: 'Blocking dependency',

          severity: 'high',

          evidenceRefs: ['evidence-1']
        }

      ]

    }));

  assert.equal(result.findings.length, 1);

});


test('Rejects duplicate finding identifiers', () => {

  const finding = {

    id: 'duplicate-id',

    title: 'Blocking dependency',

    severity: 'high',

    evidenceRefs: []

  };

  assert.throws(() =>

    createModuleResult(createInput({

      findings: [finding, finding]

    }))

  );

});


test('Rejects invalid finding severity', () => {

  assert.throws(() =>

    createModuleResult(createInput({

      findings: [

        {
          id: 'finding-1',

          title: 'Test finding',

          severity: 'invalid',

          evidenceRefs: []
        }

      ]

    }))

  );

});


test('Preserves original M1 and M2 dependencies', () => {

  assert.deepEqual(
    getModuleDependencies('M1'),
    ['M0']
  );

  assert.deepEqual(
    getModuleDependencies('M2'),
    ['M0']
  );

});


test('Preserves M3 governance dependencies', () => {

  assert.deepEqual(
    getModuleDependencies('M3'),
    ['M0', 'M1', 'M2']
  );

});


test('Identifies workflow prerequisites', () => {

  assert.deepEqual(

    getModuleDefinition('S1').prerequisites,

    ['APPROVED_MITIGATION_PLAN']

  );

});


test('Rejects unsupported schema versions', () => {

  const result =
    createModuleResult(createInput());

  result.schemaVersion = '99.0.0';

  assert.equal(
    validateModuleResult(result).valid,
    false
  );

});