import test from 'node:test';

import assert from 'node:assert/strict';

import {
  analyzeIncidentMemory,
  createIncidentMemoryRequestHandler,
  ResolutionKnowledgeRepository
} from '../src/modules/incident-memory/index.js';

import {
  PostmortemSearchAdapter
} from '../src/modules/incident-memory/adapters/postmortem-search.adapter.js';

import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  tokenize,
  termList,
  termFrequencies,
  tfidfCosine,
  extractResolutionStatement
} from '../src/modules/incident-memory/services/text-analysis.service.js';

import {
  resolveWeights
} from '../src/modules/incident-memory/services/similarity.service.js';

import {
  SIMILARITY_WEIGHTS
} from '../src/modules/incident-memory/config/incident-memory.config.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const RELATIONSHIP_TYPES = [
  'SIMILAR_TO',
  'CAUSED_BY',
  'RESOLVED_BY',
  'IMPLEMENTED_IN',
  'VERIFIED_BY',
  'FAILED_WITH',
  'SUPERSEDES',
  'ADAPTED_FROM',
  'DOCUMENTED_IN',
  'RECURRED_AFTER'
];


function analyze(snapshot = createSnapshot(), extra = {}) {

  return analyzeIncidentMemory({
    snapshot,
    snapshotId: TEST_SNAPSHOT_ID,
    ...extra
  });

}


function silentLogger() {

  return { warn() {}, error() {} };

}


/**
 * A snapshot where the OPS-2 incident was fixed, and a third incident
 * (OPS-4) recurred after it, so every relationship type can be produced.
 */
function createRecurrenceSnapshot() {

  const snapshot = createSnapshot();

  const ops2 = snapshot.context.jiraServiceManagement.incidents[1];

  Object.assign(ops2, {
    status: 'Resolved',
    statusCategory: 'done',
    resolution: 'Done',
    resolvedAt: '2026-05-10T10:00:00.000Z',
    description: `${ops2.description} Fix: added exponential backoff to retries.`
  });

  snapshot.context.jiraServiceManagement.incidents.push({
    id: '20004',
    key: 'OPS-4',
    summary: 'Gateway overload from retry storm returned',
    description: 'Retries overloaded the gateway again after timeouts.',
    status: 'Closed',
    statusCategory: 'done',
    resolution: "Won't Fix",
    createdAt: '2026-08-01T10:00:00.000Z',
    resolvedAt: '2026-08-05T10:00:00.000Z',
    labels: ['payments', 'retry'],
    projectKey: 'OPS',
    affectedServiceIds: ['ari:cloud:graph::service/payments-0001'],
    linkedIssues: [],
    discovery: { relationship: 'POTENTIALLY_RELATED_INCIDENT' }
  });

  snapshot.graph.nodes.push({
    id: 'issue:OPS-4',
    type: 'INCIDENT',
    label: 'OPS-4',
    data: {},
    sources: ['test']
  });

  return snapshot;

}


// ---------------------------------------------------------------------
// Prevention checks
// ---------------------------------------------------------------------


test('Proposes a concrete idempotency regression check for a payment retry change', () => {

  const result = analyze();

  const [first] = result.data.preventionChecks;

  assert.equal(first.mechanism, 'duplicate-processing');

  assert.equal(first.title, 'Idempotency regression test');

  assert.equal(first.priority, 'high');

  assert.ok(first.check.includes('exactly one side effect'));

  assert.ok(first.rootCauseSupport >= 2);

  assert.ok(first.evidenceRefs.length > 0);

});


test('Detects connected work that already plans a prevention check', () => {

  const retry = analyze().data.preventionChecks.find(
    check => check.mechanism === 'retry'
  );

  assert.equal(retry.coverage.status, 'planned');

  assert.deepEqual(
    retry.coverage.workItems.map(item => item.key),
    ['PAY-13']
  );

});


test('Recurrence findings carry the concrete prevention check', () => {

  const finding = analyze().findings.find(
    item => item.id === 'M2:recurrence:duplicate-processing'
  );

  assert.equal(finding.severity, 'high');

  assert.match(finding.recommendation, /^Idempotency regression test:/);

  assert.deepEqual(finding.preventionCheckIds, [
    'M2:prevention:duplicate-processing'
  ]);

});


test('Quotes documented lessons and action items from sources', () => {

  const actions = analyze().data.documentedPreventionActions;

  assert.ok(actions.some(action =>
    action.sourceType === 'POSTMORTEM' &&
    action.text.includes('idempotency keys')
  ));

  assert.ok(actions.some(action =>
    action.sourceId === 'PAY-20'
  ));

  for (const action of actions) {
    assert.ok(action.evidenceRefs.length > 0);
  }

});


test('Overview summary surfaces the top prevention check and lesson', () => {

  const { summary } = analyze();

  assert.equal(summary.topPreventionCheck, 'Idempotency regression test');

  assert.match(summary.topLesson, /idempotency/i);

  assert.ok(summary.preventionChecks >= 3);

});


test('Postmortem findings include their first documented lesson', () => {

  const finding = analyze().findings.find(
    item => item.id === 'M2:postmortem:900'
  );

  assert.match(finding.description, /Lesson:/);

  assert.ok(finding.lesson);

});


// ---------------------------------------------------------------------
// Recurrence after a fix
// ---------------------------------------------------------------------


test('Detects a problem that recurred after an earlier fix', () => {

  const result = analyze();

  const recurrence = result.data.recurrencesAfterFix.find(
    item => item.laterKey === 'OPS-2' && item.earlierKey === 'OPS-1'
  );

  assert.ok(recurrence);

  assert.ok(recurrence.sharedMechanisms.includes('retry'));

  const finding = result.findings.find(
    item => item.id === 'M2:recurred-after-fix:OPS-2:OPS-1'
  );

  assert.equal(finding.severity, 'high');

});


test('Records created before a fix are not treated as recurrences', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement.incidents[1].createdAt =
    '2025-12-01T10:00:00.000Z';

  assert.equal(analyze(snapshot).data.recurrencesAfterFix.length, 0);

});


// ---------------------------------------------------------------------
// Resolution Knowledge Graph
// ---------------------------------------------------------------------


test('Produces all ten Resolution Knowledge Graph relationship types', () => {

  const { resolutionKnowledge } = analyze(createRecurrenceSnapshot()).data;

  const types = new Set(
    resolutionKnowledge.relationships.map(item => item.type)
  );

  for (const type of RELATIONSHIP_TYPES) {
    assert.ok(types.has(type), `missing ${type}`);
  }

});


test('Every knowledge relationship states its basis and evidence', () => {

  const result = analyze(createRecurrenceSnapshot());

  const evidenceIds = new Set(result.evidence.map(item => item.id));

  const ids = new Set();

  for (const relationship of result.data.resolutionKnowledge.relationships) {

    assert.ok(relationship.basis, relationship.id);

    assert.ok(!ids.has(relationship.id), `duplicate ${relationship.id}`);

    ids.add(relationship.id);

    for (const ref of relationship.evidenceRefs) {
      assert.ok(evidenceIds.has(ref), `${relationship.id} -> ${ref}`);
    }

  }

});


test('Ineffective resolutions produce FAILED_WITH, never RESOLVED_BY', () => {

  const relationships = analyze(createRecurrenceSnapshot())
    .data.resolutionKnowledge.relationships;

  assert.ok(relationships.some(item =>
    item.type === 'FAILED_WITH' &&
    item.source === 'issue:OPS-4' &&
    item.basis === 'recorded-resolution'
  ));

  assert.ok(!relationships.some(item =>
    item.type === 'RESOLVED_BY' && item.source === 'issue:OPS-4'
  ));

});


test('Logical knowledge nodes never reuse M0 graph identifiers', () => {

  const snapshot = createRecurrenceSnapshot();

  const graphIds = new Set(snapshot.graph.nodes.map(node => node.id));

  for (const node of analyze(snapshot).data.resolutionKnowledge.nodes) {
    assert.ok(!graphIds.has(node.id), node.id);
    assert.match(node.id, /^(resolution|mechanism|strategy):/);
  }

});


// ---------------------------------------------------------------------
// Historical fix strategy (input for M4)
// ---------------------------------------------------------------------


test('Classifies a reusable historical fix (Mode A)', () => {

  const strategy = analyze().data.resolutionStrategy;

  assert.equal(strategy.mode, 'reuse');

  assert.equal(strategy.references[0].key, 'PAY-11');

  assert.ok(strategy.references[0].verification.mergedImplementation);

  assert.ok(strategy.cautions.some(item => item.includes('OPS-2')));

});


test('Excludes fixes after which the problem recurred', () => {

  const strategy = analyze().data.resolutionStrategy;

  assert.ok(strategy.excludedCandidates.some(item =>
    item.key === 'OPS-1' && item.reason.includes('recurred')
  ));

});


test('Combines partial fixes when no single fix covers the change (Mode B)', () => {

  const snapshot = createSnapshot();

  // PAY-11 no longer mentions timeouts or gateways, so no single fix
  // covers every mechanism the change shares with history.

  Object.assign(snapshot.context.dependencyTraversal.issues[1], {
    summary: 'Duplicate charge on retry',
    description: 'Customers were charged twice. Root cause: retries were not idempotent.'
  });

  const ops2 = snapshot.context.jiraServiceManagement.incidents[1];

  Object.assign(ops2, {
    status: 'Resolved',
    statusCategory: 'done',
    resolution: 'Done',
    createdAt: '2025-12-01T10:00:00.000Z',
    description: `${ops2.description} Fix: added gateway timeout budgets and backoff.`
  });

  const strategy = analyze(snapshot).data.resolutionStrategy;

  assert.equal(strategy.mode, 'adapt');

  assert.ok(strategy.references.length >= 2);

});


test('Requests a new solution when no historical fix applies', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = null;

  snapshot.context.historicalKnowledge = null;

  snapshot.context.dependencyTraversal.issues =
    snapshot.context.dependencyTraversal.issues.filter(
      issue => issue.key !== 'PAY-11'
    );

  const strategy = analyze(snapshot).data.resolutionStrategy;

  assert.equal(strategy.mode, 'generate');

  assert.equal(strategy.references.length, 0);

});


// ---------------------------------------------------------------------
// Text matching accuracy
// ---------------------------------------------------------------------


test('Synonyms make differently worded descriptions of the same problem similar', () => {

  const change = termFrequencies(termList('Duplicate payment after retry timeout'));

  const synonym = termFrequencies(termList('Double charge when request was resent after time-out'));

  const unrelated = termFrequencies(termList('Update colour of the settings page'));

  const idf = () => 1;

  assert.ok(tfidfCosine(change, synonym, idf) > 0.4);

  assert.equal(tfidfCosine(change, unrelated, idf), 0);

});


test('Canonical tokens map synonyms and drop issue keys', () => {

  const tokens = tokenize('Double charge in DB, see PAY-11');

  assert.ok(tokens.has('duplicate'));

  assert.ok(tokens.has('payment'));

  assert.ok(tokens.has('database'));

  assert.ok(![...tokens].some(token => token.includes('pay-11')));

});


test('Extracts written fix statements', () => {

  assert.equal(
    extractResolutionStatement('Investigated. Fix: added idempotency keys to retries.'),
    'added idempotency keys to retries'
  );

  assert.equal(extractResolutionStatement('Nothing was changed.'), null);

});


test('High-impact incidents raise finding severity', () => {

  const snapshot = createSnapshot();

  const finding = id => analyze(snapshot).findings.find(item => item.id === id);

  assert.equal(finding('M2:previous-incident:OPS-1').severity, 'high');

  snapshot.context.jiraServiceManagement.incidents[0].severity = null;

  snapshot.context.jiraServiceManagement.incidents[0].priority = 'Medium';

  assert.equal(finding('M2:previous-incident:OPS-1').severity, 'medium');

});


test('Accepts valid calibration weights and rejects invalid ones', () => {

  const custom = { semantic: 1, graph: 0, rootCause: 0, technology: 0, metadata: 0 };

  assert.deepEqual({ ...resolveWeights(custom) }, custom);

  assert.equal(resolveWeights({ semantic: -1 }), SIMILARITY_WEIGHTS);

  assert.equal(resolveWeights(null), SIMILARITY_WEIGHTS);

  const result = analyze(createSnapshot(), { weights: custom });

  assert.deepEqual({ ...result.data.scoring.weights }, custom);

  assert.equal(validateModuleResult(result).valid, true);

});


// ---------------------------------------------------------------------
// Supplemental postmortems
// ---------------------------------------------------------------------


test('Uses postmortems found by the targeted search without inventing graph nodes', () => {

  const snapshot = createSnapshot();

  const result = analyze(snapshot, {
    supplementalDocuments: [{
      id: '950',
      title: 'PIR: retry storm OPS-2',
      content: 'OPS-2 review. Root cause: retries without backoff. Action item: add a circuit breaker for the gateway.'
    }],
    supplementalSearch: { status: 'collected', searchedKeys: ['OPS-2'], documentsFound: 1 }
  });

  const postmortem = result.data.postmortems.find(item => item.id === '950');

  assert.ok(postmortem);

  assert.equal(postmortem.inContextGraph, false);

  assert.ok(!result.graphOverlay.highlightedNodeIds.includes('document:confluence:950'));

  assert.ok(!result.limitations.some(item => item.includes('not present in the context graph')));

  assert.equal(result.data.sourceCoverage.postmortemSearch.status, 'collected');

});


test('A failed postmortem search is reported as a limitation', () => {

  const result = analyze(createSnapshot(), {
    supplementalSearch: { status: 'failed', searchedKeys: [], documentsFound: 0 }
  });

  assert.ok(result.limitations.some(item => item.includes('Targeted postmortem search was failed')));

});


test('Postmortem search only places valid issue keys into the query', async () => {

  const calls = [];

  const adapter = new PostmortemSearchAdapter({
    requester: async (path) => {

      calls.push(String(path?.value ?? path));

      if (calls.length === 1) {
        return {
          ok: true,
          json: async () => ({
            results: [
              { content: { id: '900' } },
              { content: { id: '951' } }
            ]
          })
        };
      }

      return {
        ok: true,
        json: async () => ({
          id: '951',
          title: 'Postmortem OPS-1',
          body: {
            atlas_doc_format: {
              value: JSON.stringify({
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Lessons learned: add backoff.' }] }]
              })
            }
          }
        })
      };

    }
  });

  const search = await adapter.search(
    ['OPS-1', 'bad" OR text ~ "x', 'lowercase-1'],
    ['900']
  );

  assert.deepEqual(search.searchedKeys, ['OPS-1']);

  assert.equal(search.documents.length, 1);

  assert.equal(search.documents[0].id, '951');

  assert.match(search.documents[0].content, /Lessons learned/);

  // One search and one page fetch; page 900 was already known.

  assert.equal(calls.length, 2);

});


test('Postmortem search is skipped when there are no relevant keys', async () => {

  const adapter = new PostmortemSearchAdapter({
    requester: async () => {
      throw new Error('should not be called');
    }
  });

  const search = await adapter.search([], []);

  assert.equal(search.status, 'not-required');

});


// ---------------------------------------------------------------------
// Request flow and knowledge persistence
// ---------------------------------------------------------------------


function memoryStorage() {

  const values = new Map();

  return {
    values,
    async set(key, value) { values.set(key, structuredClone(value)); },
    async get(key) { return values.has(key) ? structuredClone(values.get(key)) : undefined; }
  };

}


function requestFixture() {

  return {
    payload: {},
    context: {
      accountId: 'account-1',
      extension: { issue: { key: 'PAY-10' } }
    }
  };

}


test('Request flow runs the targeted search and persists knowledge', async () => {

  const storage = memoryStorage();

  const searched = [];

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: {
      async getLatest() {
        return { snapshotId: TEST_SNAPSHOT_ID, snapshot: createSnapshot() };
      }
    },
    postmortemSearchAdapter: {
      async search(keys) {
        searched.push(...keys);
        return {
          status: 'collected',
          searchedKeys: keys,
          documents: [{
            id: '960',
            title: 'Post-incident review OPS-2',
            content: 'OPS-2 analysis. Lessons learned: cap retry attempts.'
          }]
        };
      }
    },
    knowledgeRepository: new ResolutionKnowledgeRepository({ storage }),
    logger: silentLogger()
  });

  const response = await handler(requestFixture());

  assert.equal(response.success, true);

  assert.ok(searched.includes('OPS-1'));

  assert.ok(response.result.data.postmortems.some(item => item.id === '960'));

  assert.equal(response.knowledgePersistence.status, 'persisted');

  assert.equal(storage.values.size, 1);

});


test('Search and storage failures do not fail the analysis', async () => {

  const handler = createIncidentMemoryRequestHandler({
    snapshotRepository: {
      async getLatest() {
        return { snapshotId: TEST_SNAPSHOT_ID, snapshot: createSnapshot() };
      }
    },
    postmortemSearchAdapter: {
      async search() { throw new Error('HTTP 500'); }
    },
    knowledgeRepository: {
      async save() { throw new Error('quota'); }
    },
    logger: silentLogger()
  });

  const response = await handler(requestFixture());

  assert.equal(response.success, true);

  assert.equal(response.knowledgePersistence.status, 'failed');

  assert.equal(response.result.data.sourceCoverage.postmortemSearch.status, 'failed');

});


test('Knowledge repository is isolated per user and verifies integrity', async () => {

  const storage = memoryStorage();

  const repository = new ResolutionKnowledgeRepository({ storage });

  const result = analyze();

  await repository.save(result, 'account-1', 'PAY-10');

  const stored = await repository.get('account-1', 'PAY-10');

  assert.equal(stored.snapshotId, TEST_SNAPSHOT_ID);

  assert.equal(await repository.get('account-2', 'PAY-10'), null);

  // Tamper with the stored knowledge.

  const [key] = storage.values.keys();

  storage.values.get(key).knowledge.relationships.pop();

  await assert.rejects(
    () => repository.get('account-1', 'PAY-10'),
    /integrity/
  );

});


test('Knowledge repository requires a storage provider and scope', async () => {

  assert.throws(() => new ResolutionKnowledgeRepository({}));

  const repository = new ResolutionKnowledgeRepository({ storage: memoryStorage() });

  await assert.rejects(() => repository.save(analyze(), null, 'PAY-10'));

});
