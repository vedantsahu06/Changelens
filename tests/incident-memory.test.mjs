import test from 'node:test';

import assert from 'node:assert/strict';

import {
  analyzeIncidentMemory,
  IncidentMemoryInputError,
  INCIDENT_MEMORY_MODULE_ID
} from '../src/modules/incident-memory/index.js';

import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';

import {
  getModuleDependencies
} from '../src/shared/contracts/module-registry.js';

import {
  tokenize,
  termList,
  termFrequencies,
  detectMechanisms,
  extractRootCauseStatement,
  extractLessons,
  setSimilarity
} from '../src/modules/incident-memory/services/text-analysis.service.js';

import {
  classifyFixEffectiveness,
  combineDimensions,
  scoreRecord
} from '../src/modules/incident-memory/services/similarity.service.js';

import {
  buildChangeProfile,
  extractHistoricalRecords
} from '../src/modules/incident-memory/services/record-extraction.service.js';

import {
  detectPostmortemMarker
} from '../src/modules/incident-memory/services/postmortem.service.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


function analyze(snapshot = createSnapshot()) {

  return analyzeIncidentMemory({
    snapshot,
    snapshotId: TEST_SNAPSHOT_ID
  });

}


function findMatch(result, key) {

  return result.data.historicalMatches.find(
    match => match.key === key
  );

}


// ---------------------------------------------------------------------
// Shared contract and dependencies
// ---------------------------------------------------------------------


test('M2 produces a valid shared module result', () => {

  const result = analyze();

  assert.equal(result.module, 'M2');

  assert.equal(INCIDENT_MEMORY_MODULE_ID, 'M2');

  assert.equal(result.snapshotId, TEST_SNAPSHOT_ID);

  assert.deepEqual(validateModuleResult(result), {
    valid: true,
    errors: []
  });

});


test('M2 result survives JSON serialization unchanged', () => {

  const result = analyze();

  const roundTripped = JSON.parse(JSON.stringify(result));

  assert.deepEqual(roundTripped, result);

  assert.equal(validateModuleResult(roundTripped).valid, true);

});


test('M2 depends only on M0 and remains an M3 dependency', () => {

  assert.deepEqual(getModuleDependencies('M2'), ['M0']);

  assert.ok(getModuleDependencies('M3').includes('M2'));

});


test('Completed status when every M2 source was collected', () => {

  assert.equal(analyze().status, 'completed');

});


// ---------------------------------------------------------------------
// Input validation and snapshot identity
// ---------------------------------------------------------------------


test('Rejects missing snapshot identity', () => {

  assert.throws(
    () => analyzeIncidentMemory({ snapshot: createSnapshot() }),
    error =>
      error instanceof IncidentMemoryInputError &&
      error.code === 'INVALID_SNAPSHOT_ID'
  );

});


test('Rejects malformed snapshot identity', () => {

  assert.throws(
    () => analyzeIncidentMemory({
      snapshot: createSnapshot(),
      snapshotId: '../../etc/passwd'
    }),
    IncidentMemoryInputError
  );

});


test('Returns a failed result for a non-object snapshot', () => {

  const result = analyzeIncidentMemory({
    snapshot: null,
    snapshotId: TEST_SNAPSHOT_ID
  });

  assert.equal(result.status, 'failed');

  assert.equal(validateModuleResult(result).valid, true);

  assert.ok(result.limitations.length > 0);

});


test('Returns a failed result when the root issue is missing', () => {

  const snapshot = createSnapshot();

  snapshot.context.jira.issue = {};

  const result = analyze(snapshot);

  assert.equal(result.status, 'failed');

  assert.equal(result.findings.length, 0);

});


test('Refuses to analyse a snapshot that failed M0 integrity validation', () => {

  const result = analyze(createSnapshot({
    validation: { status: 'invalid' }
  }));

  assert.equal(result.status, 'failed');

  assert.ok(
    result.limitations.some(item => item.includes('integrity'))
  );

});


test('Returns a failed result for malformed source data', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = 'not-an-object';

  assert.equal(analyze(snapshot).status, 'failed');

});


// ---------------------------------------------------------------------
// Partial execution and source availability
// ---------------------------------------------------------------------


test('Unavailable incident source produces a partial result, not "no incidents"', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = null;

  snapshot.sources.jiraServiceManagement = { status: 'failed' };

  const result = analyze(snapshot);

  assert.equal(result.status, 'partial');

  assert.equal(result.data.previousIncidents.length, 0);

  const gap = result.findings.find(
    finding => finding.id === 'M2:coverage:operational-incidents'
  );

  assert.ok(gap);

  assert.equal(gap.severity, 'unknown');

  assert.ok(
    result.limitations.some(item => item.includes('Jira Service Management'))
  );

});


test('Partially collected sources are reported as limitations', () => {

  const snapshot = createSnapshot();

  snapshot.sources.historicalKnowledge = { status: 'partial' };

  const result = analyze(snapshot);

  assert.equal(result.status, 'partial');

  assert.ok(
    result.limitations.some(item => item.includes('only partly collected'))
  );

});


test('Missing graph keeps analysis but yields an empty overlay', () => {

  const snapshot = createSnapshot();

  delete snapshot.graph;

  const result = analyze(snapshot);

  assert.equal(result.status, 'partial');

  assert.deepEqual(result.graphOverlay.highlightedNodeIds, []);

  assert.ok(result.data.historicalMatches.length > 0);

});


test('Historical risk is unknown, not safe, when sources are missing and nothing is found', () => {

  const snapshot = createSnapshot();

  snapshot.context.jiraServiceManagement = null;

  snapshot.context.historicalKnowledge = null;

  snapshot.context.confluence = null;

  snapshot.context.dependencyTraversal = null;

  const result = analyze(snapshot);

  assert.equal(result.summary.historicalRisk, 'unknown');

  assert.equal(result.data.historicalMatches.length, 0);

});


// ---------------------------------------------------------------------
// Historical analysis
// ---------------------------------------------------------------------


test('Identifies previous incidents and preserves explicit versus inferred links', () => {

  const result = analyze();

  assert.deepEqual(
    [...result.data.previousIncidents].sort(),
    ['OPS-1', 'OPS-2']
  );

  assert.equal(findMatch(result, 'OPS-1').relationship, 'EXPLICIT_LINK');

  assert.equal(findMatch(result, 'OPS-1').explicitlyLinked, true);

  assert.equal(findMatch(result, 'OPS-2').relationship, 'INFERRED');

  assert.equal(findMatch(result, 'OPS-2').explicitlyLinked, false);

});


test('Excludes weakly related inferred records', () => {

  const result = analyze();

  assert.equal(findMatch(result, 'OPS-3'), undefined);

  assert.equal(findMatch(result, 'PAY-21'), undefined);

  assert.ok(result.metadata.statistics.weakInferredExcluded >= 2);

});


test('Includes prior failures from the dependency context but not ordinary tasks', () => {

  const result = analyze();

  assert.deepEqual(result.data.priorFailures, ['PAY-11']);

  assert.equal(findMatch(result, 'PAY-12'), undefined);

});


test('Never treats the change itself as a historical record', () => {

  const result = analyze();

  assert.equal(findMatch(result, 'PAY-10'), undefined);

});


test('Unresolved explicitly connected incidents are high severity', () => {

  const snapshot = createSnapshot();

  const incident = snapshot.context.jiraServiceManagement.incidents[0];

  incident.statusCategory = 'indeterminate';

  incident.status = 'Investigating';

  incident.resolution = null;

  const finding = analyze(snapshot).findings.find(
    item => item.id === 'M2:previous-incident:OPS-1'
  );

  assert.equal(finding.severity, 'high');

});


test('Detects recurring root-cause patterns present in the change', () => {

  const result = analyze();

  const retry = result.data.rootCausePatterns.find(
    pattern => pattern.id === 'retry'
  );

  assert.ok(retry);

  assert.equal(retry.presentInChange, true);

  assert.ok(retry.occurrences >= 2);

  assert.equal(retry.detection, 'inferred-from-text');

  assert.ok(
    result.findings.some(finding => finding.id === 'M2:recurrence:retry')
  );

});


test('Identifies relevant postmortems and extracts documented lessons', () => {

  const result = analyze();

  assert.equal(result.data.postmortems.length, 1);

  const [postmortem] = result.data.postmortems;

  assert.equal(postmortem.id, '900');

  assert.deepEqual(postmortem.mentionedRecordKeys, ['OPS-1']);

  assert.ok(postmortem.lessons.length > 0);

  assert.match(postmortem.rootCauseStatement, /idempotent/);

});


test('Ignores documents that are not postmortems', () => {

  const result = analyze();

  assert.ok(
    !result.data.postmortems.some(item => item.id === '901')
  );

});


test('Builds Resolution Knowledge Graph relationships with their basis', () => {

  const relationships = analyze().data.resolutionRelationships;

  const types = new Set(relationships.map(item => item.type));

  for (const type of [
    'SIMILAR_TO',
    'CAUSED_BY',
    'DOCUMENTED_IN',
    'IMPLEMENTED_IN'
  ]) {
    assert.ok(types.has(type), `missing ${type}`);
  }

  for (const relationship of relationships) {
    assert.ok(relationship.basis);
    assert.ok(relationship.evidenceRefs.length > 0);
  }

  // SIMILAR_TO is only used for inferred records.

  assert.ok(
    !relationships.some(item =>
      item.type === 'SIMILAR_TO' && item.target === 'issue:OPS-1'
    )
  );

});


// ---------------------------------------------------------------------
// Evidence traceability, findings and overlays
// ---------------------------------------------------------------------


test('Every finding references existing evidence', () => {

  const result = analyze();

  const evidenceIds = new Set(result.evidence.map(item => item.id));

  for (const finding of result.findings) {

    if (finding.category === 'coverage-gap') continue;

    assert.ok(finding.evidenceRefs.length > 0, finding.id);

    for (const ref of finding.evidenceRefs) {
      assert.ok(evidenceIds.has(ref), `${finding.id} -> ${ref}`);
    }

  }

});


test('Finding identifiers are unique and severities are valid', () => {

  const result = analyze();

  const ids = result.findings.map(finding => finding.id);

  assert.equal(new Set(ids).size, ids.length);

  for (const finding of result.findings) {
    assert.ok(
      ['critical', 'high', 'medium', 'low', 'informational', 'unknown']
        .includes(finding.severity)
    );
  }

});


test('Findings are ordered from most to least severe', () => {

  const order = ['critical', 'high', 'medium', 'low', 'informational', 'unknown'];

  const severities = analyze().findings.map(finding =>
    order.indexOf(finding.severity)
  );

  assert.deepEqual(severities, [...severities].sort((a, b) => a - b));

});


test('Graph overlay only references existing M0 graph identifiers', () => {

  const snapshot = createSnapshot();

  const result = analyze(snapshot);

  const nodeIds = new Set(snapshot.graph.nodes.map(node => node.id));

  const edgeIds = new Set(snapshot.graph.edges.map(edge => edge.id));

  assert.ok(result.graphOverlay.highlightedNodeIds.length > 0);

  for (const id of result.graphOverlay.highlightedNodeIds) {
    assert.ok(nodeIds.has(id), id);
  }

  for (const id of result.graphOverlay.highlightedEdgeIds) {
    assert.ok(edgeIds.has(id), id);
  }

  for (const annotation of result.graphOverlay.annotations) {
    assert.ok(nodeIds.has(annotation.targetId));
  }

});


test('Records missing from the graph are reported, not invented', () => {

  const snapshot = createSnapshot();

  snapshot.graph.nodes = snapshot.graph.nodes.filter(
    node => node.id !== 'issue:OPS-2'
  );

  const result = analyze(snapshot);

  assert.ok(!result.graphOverlay.highlightedNodeIds.includes('issue:OPS-2'));

  assert.ok(
    result.limitations.some(item => item.includes('not present in the context graph'))
  );

});


test('Output size is bounded for large histories', () => {

  const snapshot = createSnapshot();

  snapshot.context.historicalKnowledge.candidates = Array.from(
    { length: 200 },
    (_, index) => ({
      key: `OLD-${index + 1}`,
      summary: 'Payment retry duplicate charge after gateway timeout',
      description: 'Retries caused duplicate charges.',
      issueType: 'Bug',
      statusCategory: 'done',
      resolution: 'Fixed',
      labels: ['payments', 'retry'],
      components: [{ name: 'Checkout' }]
    })
  );

  const result = analyze(snapshot);

  assert.ok(result.data.historicalMatches.length <= 15);

  assert.ok(result.metadata.statistics.recordsEvaluated <= 60);

  assert.equal(result.metadata.statistics.recordsTruncated, true);

  assert.ok(
    result.findings.filter(
      finding => finding.category === 'similar-historical-issue'
    ).length <= 5
  );

});


test('Analysis does not mutate the input snapshot', () => {

  const snapshot = createSnapshot();

  const before = JSON.stringify(snapshot);

  analyze(snapshot);

  assert.equal(JSON.stringify(snapshot), before);

});


// ---------------------------------------------------------------------
// Similarity engine units
// ---------------------------------------------------------------------


test('Similar wording alone is flagged as insufficient evidence', () => {

  const change = buildChangeProfile(createSnapshot());

  const similarity = scoreRecord(change, {
    key: 'X-1',
    nodeId: 'issue:X-1',
    relationship: 'INFERRED',
    recordType: 'HISTORICAL_ISSUE',
    summary: 'Payment requests page',
    tokens: tokenize('payment requests automatic gateway'),
    terms: termFrequencies(termList('payment requests automatic gateway')),
    summaryTerms: termFrequencies(termList('Payment requests page')),
    mechanisms: [],
    technologies: [],
    labels: [],
    components: [],
    serviceIds: [],
    linkedIssueKeys: [],
    pullRequests: []
  });

  assert.ok(
    similarity.cautions.some(item => item.startsWith('Similar wording only'))
  );

});


test('Dimensions without information are excluded from the weighted score', () => {

  assert.equal(
    combineDimensions(
      { semantic: 1, graph: null, rootCause: null, technology: null, metadata: null },
      { semantic: 0.25, graph: 0.25, rootCause: 0.25, technology: 0.1, metadata: 0.15 }
    ),
    1
  );

  assert.equal(setSimilarity([], []), null);

  assert.equal(setSimilarity(['a'], []), 0);

});


test('Classifies fix effectiveness from recorded resolution', () => {

  assert.equal(
    classifyFixEffectiveness({ statusCategory: 'done', resolution: 'Fixed' }),
    'effective'
  );

  assert.equal(
    classifyFixEffectiveness({ statusCategory: 'done', resolution: 'Won’t Fix' }),
    'ineffective'
  );

  assert.equal(
    classifyFixEffectiveness({ statusCategory: 'indeterminate', resolution: null }),
    'unresolved'
  );

  assert.equal(
    classifyFixEffectiveness({ statusCategory: 'done', resolution: null }),
    'unknown'
  );

});


test('Text analysis detects mechanisms, root causes and lessons', () => {

  assert.deepEqual(
    detectMechanisms('Requests timed out and retries caused duplicates').sort(),
    ['duplicate-processing', 'retry', 'timeout']
  );

  assert.equal(
    extractRootCauseStatement('Root cause: missing idempotency key on retries.'),
    'missing idempotency key on retries'
  );

  // "caused" and "because" are not root-cause statements.

  assert.equal(
    extractRootCauseStatement('Retries caused overload because of load.'),
    null
  );

  assert.deepEqual(
    extractLessons('Intro text here. Lessons learned: add backoff to retries. Unrelated sentence here.'),
    ['Lessons learned: add backoff to retries.']
  );

  assert.ok(!tokenize('See PAY-11 for details').has('pay-11'));

});


test('Detects postmortem markers in titles and content', () => {

  assert.equal(detectPostmortemMarker({ title: 'PIR: outage' }), 'title');

  assert.equal(
    detectPostmortemMarker({ title: 'Notes', content: 'Post-incident review of OPS-9' }),
    'content'
  );

  assert.equal(detectPostmortemMarker({ title: 'Design', content: 'Architecture' }), null);

});


test('Merges duplicate records and keeps the strongest relationship', () => {

  const snapshot = createSnapshot();

  // OPS-1 also appears as an inferred historical candidate.

  snapshot.context.historicalKnowledge.candidates.push({
    key: 'OPS-1',
    summary: 'Duplicate customer charges following payment timeout',
    labels: ['payments']
  });

  const change = buildChangeProfile(snapshot);

  const { records } = extractHistoricalRecords(snapshot, change);

  const merged = records.filter(record => record.key === 'OPS-1');

  assert.equal(merged.length, 1);

  assert.equal(merged[0].relationship, 'EXPLICIT_LINK');

  assert.equal(merged[0].recordType, 'INCIDENT');

  assert.deepEqual(
    merged[0].origins.sort(),
    ['historicalKnowledge', 'jiraServiceManagement']
  );

});
