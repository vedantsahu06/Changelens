import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ContextValidationService
} from '../src/modules/context-discovery/services/context-validation.service.js';

const validator = new ContextValidationService();


function createSnapshot() {

  return {
    schemaVersion: '1.0.0',

    context: {
      jira: {
        issue: {
          key: 'TEST-1'
        }
      }
    },

    sources: {
      jira: {
        status: 'collected'
      }
    },

    graph: {

      rootId: 'issue:TEST-1',

      nodes: [
        {
          id: 'issue:TEST-1',
          type: 'ISSUE'
        },
        {
          id: 'issue:TEST-2',
          type: 'ISSUE'
        }
      ],

      edges: [
        {
          id: 'edge-1',
          source: 'issue:TEST-1',
          target: 'issue:TEST-2',
          type: 'ISSUE_LINK'
        }
      ],

      statistics: {
        nodeCount: 2,
        edgeCount: 1
      }
    }
  };
}


test('Accepts a valid snapshot', () => {

  const result =
    validator.validate(createSnapshot());

  assert.equal(result.status, 'valid');

  assert.equal(
    result.graphIntegrity,
    'passed'
  );

});


test('Rejects duplicate graph nodes', () => {

  const snapshot = createSnapshot();

  snapshot.graph.nodes.push({
    id: 'issue:TEST-1'
  });

  snapshot.graph.statistics.nodeCount = 3;

  const result = validator.validate(snapshot);

  assert.equal(result.status, 'invalid');

  assert.ok(
    result.errors.some(
      error => error.code === 'DUPLICATE_NODE'
    )
  );

});


test('Rejects dangling relationships', () => {

  const snapshot = createSnapshot();

  snapshot.graph.edges[0].target =
    'issue:NONEXISTENT';

  const result = validator.validate(snapshot);

  assert.equal(result.status, 'invalid');

  assert.ok(
    result.errors.some(
      error =>
        error.code === 'DANGLING_RELATIONSHIP'
    )
  );

});


test('Rejects incorrect graph statistics', () => {

  const snapshot = createSnapshot();

  snapshot.graph.statistics.nodeCount = 100;

  const result = validator.validate(snapshot);

  assert.equal(result.status, 'invalid');

  assert.ok(
    result.errors.some(
      error => error.code === 'NODE_COUNT_MISMATCH'
    )
  );

});


test('Rejects incorrect root identity', () => {

  const snapshot = createSnapshot();

  snapshot.graph.rootId = 'issue:TEST-2';

  const result = validator.validate(snapshot);

  assert.equal(result.status, 'invalid');

});


test('Accepts optional source limitations', () => {

  const snapshot = createSnapshot();

  snapshot.sources.bitbucket = {
    status: 'not_integrated'
  };

  const result = validator.validate(snapshot);

  assert.equal(
    result.status,
    'valid-with-limitations'
  );

  assert.equal(result.errors.length, 0);

});


test('Rejects missing service dependencies', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = {
    serviceDependencies: {
      relationships: [
        {
          sourceServiceId: 'service-a',
          targetServiceId: 'service-b',
          sourceName: 'Service A',
          targetName: 'Service B'
        }
      ]
    }
  };

  const result = validator.validate(snapshot);

  assert.ok(
    result.errors.some(
      error =>
        error.code === 'SERVICE_DEPENDENCY_MISSING'
    )
  );

});


test('Rejects missing historical graph entries', () => {

  const snapshot = createSnapshot();

  snapshot.context.historicalKnowledge = {
    candidates: [
      {
        key: 'TEST-3'
      }
    ]
  };

  const result = validator.validate(snapshot);

  assert.ok(
    result.errors.some(
      error =>
        error.code === 'HISTORICAL_GRAPH_MISMATCH'
    )
  );

});

test('validation reports a missing service dependency edge', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = {
    serviceDependencies: {
      relationships: [{
        sourceServiceId: 'a',
        targetServiceId: 'b',
        sourceName: 'A',
        targetName: 'B'
      }]
    }
  };

  const result = validator.validate(snapshot);

  assert.ok(result.errors.some(error => error.code === 'SERVICE_DEPENDENCY_MISSING'));
});


test('validation stays fast on large graphs', () => {

  const snapshot = createSnapshot();
  const count = 15000;

  snapshot.graph.nodes = [{ id: 'issue:TEST-1', type: 'ISSUE' }];
  snapshot.graph.edges = [];
  snapshot.context.historicalKnowledge = { candidates: [] };

  for (let index = 2; index < count; index++) {
    snapshot.graph.nodes.push({ id: `issue:TEST-${index}`, type: 'HISTORICAL_ISSUE' });
    snapshot.graph.edges.push({
      id: `edge-${index}`,
      source: 'issue:TEST-1',
      target: `issue:TEST-${index}`,
      type: 'POTENTIALLY_RELATED_HISTORICAL_ISSUE'
    });
    snapshot.context.historicalKnowledge.candidates.push({ key: `TEST-${index}` });
  }

  snapshot.graph.statistics = {
    nodeCount: snapshot.graph.nodes.length,
    edgeCount: snapshot.graph.edges.length
  };

  const started = Date.now();
  const result = validator.validate(snapshot);

  assert.equal(result.graphIntegrity, 'passed');
  assert.ok(Date.now() - started < 1000, 'validation is not quadratic');
});
