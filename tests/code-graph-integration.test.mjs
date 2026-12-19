import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildContextGraph
} from '../src/modules/context-discovery/graph/graph-builder.js';
import {
  buildCodeGraphEntities,
  codeSourceFileNodeId,
  codeSymbolNodeId
} from '../src/modules/code-intelligence/services/graph-overlay.service.js';
import {
  ContextValidationService
} from '../src/modules/context-discovery/services/context-validation.service.js';
import {
  buildSnapshotWithCode,
  buildCodeContext,
  REPOSITORY_ID,
  COMMIT
} from './fixtures/code-intelligence.fixture.mjs';


test('Code graph overlay produces stable repository, PR, file, symbol and import entities', () => {
  const codeContext = buildCodeContext({
    pullRequests: [{
      ...buildCodeContext().pullRequests[0],
      id: 'bitbucket:pay/api:7',
      sourcePullRequestId: 'ari:cloud:jira:site:pull-request/1'
    }]
  });
  const first = buildCodeGraphEntities(codeContext);
  const second = buildCodeGraphEntities(codeContext);

  assert.deepEqual(first, second);
  assert.equal(first.nodes.some(node => node.type === 'REPOSITORY'), true);
  assert.equal(first.nodes.some(node => node.type === 'PULL_REQUEST'), true);
  assert.equal(first.nodes.some(node => node.type === 'SOURCE_FILE' && node.data.path === 'src/auth.js'), true);
  assert.equal(first.nodes.some(node => node.type === 'SOURCE_FILE' && node.data.path === 'src/helper.js'), true);
  assert.equal(first.nodes.some(node => node.type === 'CODE_SYMBOL' && node.data.name === 'loginHandler'), true);
  assert.ok(first.edges.some(edge => edge.type === 'PART_OF_REPOSITORY'));
  assert.ok(first.edges.some(edge => edge.type === 'MODIFIES_FILE'));
  assert.ok(first.edges.some(edge => edge.type === 'CONTAINS_SYMBOL'));
  assert.ok(first.edges.some(edge => edge.type === 'IMPORTS'));

  assert.equal(codeSourceFileNodeId(REPOSITORY_ID, 'src/auth.js'), `source-file:${first.nodes.find(node => node.data.path === 'src/auth.js').id.split(':')[1]}`);
  assert.match(codeSymbolNodeId('symbol:login'), /^code-symbol:symbol:login$/);
});


test('Graph builder merges code entities without duplicates or dangling edges', () => {
  const snapshot = buildSnapshotWithCode({
    codeContext: buildCodeContext({
      pullRequests: [{
        ...buildCodeContext().pullRequests[0],
        id: 'bitbucket:pay/api:7',
        sourcePullRequestId: 'ari:cloud:jira:site:pull-request/1'
      }]
    })
  });

  const graph = buildContextGraph(snapshot);
  const nodeIds = graph.nodes.map(node => node.id);
  const edgeIds = graph.edges.map(edge => edge.id);
  assert.equal(new Set(nodeIds).size, nodeIds.length);
  assert.equal(new Set(edgeIds).size, edgeIds.length);

  const nodeIdSet = new Set(nodeIds);
  for (const edge of graph.edges) {
    assert.ok(nodeIdSet.has(edge.source), edge.id);
    assert.ok(nodeIdSet.has(edge.target), edge.id);
    assert.notEqual(edge.source, edge.target);
  }

  // The existing development pull request node is reused, not duplicated.
  const linkedPr = graph.nodes.find(node =>
    node.id === 'external:ari:cloud:jira:site:pull-request/1'
  );
  assert.ok(linkedPr);
  assert.equal(linkedPr.sources.includes('teamworkGraph'), true);
  assert.equal(linkedPr.sources.includes('bitbucket'), true);
  assert.equal(
    graph.nodes.filter(node => node.id === linkedPr.id).length,
    1
  );

  const fileNode = graph.nodes.find(node =>
    node.type === 'SOURCE_FILE' && node.data.path === 'src/auth.js'
  );
  assert.ok(fileNode);
  assert.equal(fileNode.id, codeSourceFileNodeId(REPOSITORY_ID, 'src/auth.js'));

  const symbolNode = graph.nodes.find(node =>
    node.type === 'CODE_SYMBOL' && node.data.name === 'loginHandler'
  );
  assert.ok(symbolNode);
  assert.equal(symbolNode.id, codeSymbolNodeId('symbol:login'));

  assert.equal(graph.statistics.nodeCount, graph.nodes.length);
  assert.equal(graph.statistics.edgeCount, graph.edges.length);
  assert.equal(graph.statistics.countsByType.SOURCE_FILE >= 2, true);
  assert.equal(graph.statistics.countsByType.CODE_SYMBOL >= 2, true);

  const validation = new ContextValidationService().validate({
    ...snapshot,
    graph,
    validation: { status: 'valid' }
  });
  assert.equal(validation.graphIntegrity, 'passed', JSON.stringify(validation.errors));
});


test('Manual repository associations connect code entities to the change root', () => {
  const base = buildCodeContext();
  const manualCodeContext = buildCodeContext({
    pullRequests: [],
    changedFiles: [],
    repositories: [base.repositories[0]],
    sourceFiles: base.sourceFiles,
    symbols: base.symbols,
    changedSymbols: [],
    dependencies: base.dependencies
  });
  const snapshot = buildSnapshotWithCode({ codeContext: manualCodeContext });
  const graph = buildContextGraph(snapshot);

  const repository = graph.nodes.find(node =>
    node.type === 'REPOSITORY' &&
    Array.isArray(node.sources) &&
    node.sources.includes('bitbucket')
  );
  assert.ok(repository);
  assert.ok(graph.edges.some(edge =>
    edge.source === graph.rootId &&
    edge.target === repository.id &&
    edge.type === 'LINKED_REPOSITORY'
  ));

  const fileNode = graph.nodes.find(node => node.type === 'SOURCE_FILE' && node.data.path === 'src/auth.js');
  assert.ok(fileNode);
  assert.ok(graph.edges.some(edge =>
    edge.source === repository.id &&
    edge.target === fileNode.id &&
    edge.type === 'CONTAINS_FILE'
  ));
  const symbolNode = graph.nodes.find(node => node.type === 'CODE_SYMBOL' && node.data.name === 'loginHandler');
  assert.ok(symbolNode);
  assert.ok(graph.edges.some(edge =>
    edge.source === fileNode.id &&
    edge.target === symbolNode.id &&
    edge.type === 'CONTAINS_SYMBOL'
  ));

  const validation = new ContextValidationService().validate({
    ...snapshot,
    graph,
    validation: { status: 'valid' }
  });
  assert.equal(validation.graphIntegrity, 'passed', JSON.stringify(validation.errors));
});


test('Graphs without code context are unchanged by the code overlay', () => {
  const snapshot = buildSnapshotWithCode({ codeContext: null });
  const graph = buildContextGraph(snapshot);
  assert.equal(graph.nodes.some(node => node.sources?.includes('bitbucket')), false);
  assert.equal(graph.edges.some(edge => edge.type === 'CONTAINS_SYMBOL'), false);
  assert.equal(graph.statistics.nodeCount, graph.nodes.length);
});
