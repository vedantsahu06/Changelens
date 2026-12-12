/**
 * Overview tab model: the heading, tiles and key findings must agree.
 *
 * Runs the real M2 analysis on a PLAT-30-shaped snapshot and feeds the
 * result through the panel's pure selectors (no React needed).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeIncidentMemory } from '../src/modules/incident-memory/index.js';

import { selectOverview } from '../static/hello-world/src/utils/contextSelectors.js';
import { buildOverviewModel } from '../static/hello-world/src/utils/overviewModel.js';
import { selectIncidentMemoryFindings } from '../static/hello-world/src/utils/incidentMemorySelectors.js';

import { TEST_SNAPSHOT_ID } from './fixtures/incident-memory-snapshot.mjs';
import { platSnapshot } from './fixtures/plat-30-snapshot.mjs';


function modelFor(snapshot, incidentMemory) {

  return buildOverviewModel(selectOverview(snapshot), incidentMemory);

}


function ready(snapshot) {

  return {
    status: 'ready',
    result: analyzeIncidentMemory({ snapshot, snapshotId: TEST_SNAPSHOT_ID }),
    error: null
  };

}


const metric = (model, id) => model.metrics.find(item => item.id === id);


test('PLAT-30: heading, tiles and findings agree about the downstream bug', () => {

  const snapshot = platSnapshot();

  const model = modelFor(snapshot, ready(snapshot));

  // Heading reflects the M2 result instead of "Context collected".
  assert.equal(model.assessment.title, 'High-priority work depends on this change');
  assert.equal(model.assessment.tone, 'danger');
  assert.match(model.assessment.description, /PLAT-33511/);

  // The open bug is counted, and it is not called a past failure.
  assert.equal(metric(model, 'open-issues').value, 1);
  assert.equal(metric(model, 'open-issues').description, '1 waiting on this change');
  assert.equal(metric(model, 'open-issues').tone, 'danger');

  assert.equal(metric(model, 'past-failures').value, 0);
  assert.equal(metric(model, 'past-failures').description, 'None found for this kind of change');

  assert.equal(metric(model, 'blockers').value, 0);
  assert.equal(metric(model, 'blockers').description, 'Nothing blocks this change');

  const top = model.findings[0];
  assert.match(top.title, /^Downstream bug waiting on this change: PLAT-33511/);
  assert.equal(top.severityLabel, 'High');
  assert.doesNotMatch(top.description, /Incident Memory ·/);

});


test('while M2 is loading the tiles say so instead of showing 0', () => {

  const snapshot = platSnapshot();

  const model = modelFor(snapshot, { status: 'loading', result: null });

  assert.equal(metric(model, 'past-failures').value, null);
  assert.equal(metric(model, 'past-failures').description, 'Analysing history…');
  assert.match(model.assessment.description, /Checking incident history/);

});


test('no risks found reads as a positive result', () => {

  const snapshot = platSnapshot({ bugStatus: 'Done', bugStatusCategory: 'done', bugPriority: 'Low' });

  const model = modelFor(snapshot, ready(snapshot));

  assert.equal(metric(model, 'open-issues').value, 0);
  assert.equal(model.assessment.title, 'No known risks found');
  assert.equal(model.assessment.tone, 'success');

});


test('a real prior failure drives the "failed before" heading', () => {

  const snapshot = platSnapshot({ relationship: 'relates to', bugCreatedOffset: -40 });

  const model = modelFor(snapshot, ready(snapshot));

  assert.equal(model.assessment.title, 'Similar changes have failed before');
  assert.equal(metric(model, 'past-failures').value, 1);
  assert.equal(metric(model, 'past-failures').tone, 'danger');

});


test('without M2 the panel falls back to M0 data', () => {

  const snapshot = platSnapshot();

  const model = modelFor(snapshot, { status: 'unavailable', result: null });

  assert.equal(model.assessment.title, 'No blockers found');
  assert.match(model.assessment.description, /could not be analysed/);
  assert.equal(metric(model, 'past-failures').description, 'Unranked search matches');

});


test('M2 finding descriptions are plain prose', () => {

  const snapshot = platSnapshot();

  const [finding] = selectIncidentMemoryFindings(ready(snapshot).result);

  assert.equal(finding.type, 'incident');
  assert.equal(finding.riskLevel, 'high');
  assert.doesNotMatch(finding.description, /^Incident Memory/);

});


test('graph labels follow the M2 classification (no "past issue" for newer records)', async () => {

  const { applyRecordClasses } = await import('../static/hello-world/src/utils/incidentMemorySelectors.js');

  const graph = {
    rootId: 'issue:PLAT-33569',
    nodes: [
      { id: 'issue:PLAT-33569', type: 'ISSUE' },
      { id: 'issue:PLAT-33570', type: 'HISTORICAL_ISSUE' },
      { id: 'issue:PLAT-1', type: 'HISTORICAL_ISSUE' }
    ],
    edges: [
      { id: 'e1', source: 'issue:PLAT-33569', target: 'issue:PLAT-33570', type: 'POTENTIALLY_RELATED_HISTORICAL_ISSUE', label: 'Historical match' },
      { id: 'e2', source: 'issue:PLAT-33569', target: 'issue:PLAT-1', type: 'POTENTIALLY_RELATED_HISTORICAL_ISSUE', label: 'Historical match' }
    ]
  };

  const result = {
    data: {
      historicalMatches: [
        { key: 'PLAT-33570', nodeId: 'issue:PLAT-33570', recordClass: 'OPEN_RELATED', fixEffectiveness: 'effective', statusCategory: 'done', explicitlyLinked: false },
        { key: 'PLAT-1', nodeId: 'issue:PLAT-1', recordClass: 'HISTORICAL', explicitlyLinked: false }
      ]
    }
  };

  const labelled = applyRecordClasses(graph, result);

  assert.equal(labelled.nodes[1].displayType, 'Recent related issue');
  assert.equal(labelled.edges[0].displayLabel, 'Similar, raised later');

  // Genuine history keeps its labels.
  assert.equal(labelled.nodes[2].displayType, undefined);
  assert.equal(labelled.edges[1].displayLabel, undefined);

  // No M2 result: graph unchanged.
  assert.equal(applyRecordClasses(graph, null), graph);

});


// M1 Blast Radius metrics are folded into the same model as M2.

function overviewWith(metrics) {

  return {
    metrics: {
      directBlockers: 0,
      unresolvedBlockers: 0,
      unknownBlockers: 0,
      criticalServices: 0,
      unresolvedIncidents: 0,
      historicalMatches: 0,
      transitiveBlockers: null,
      impactSeverity: null,
      impactCoverage: null,
      ...metrics
    },
    unresolvedIncidents: [],
    findings: [],
    graphIntegrity: 'passed',
    validationStatus: 'valid'
  };

}


test('M1: high blast radius impact sets the heading and impact line', () => {

  const model = buildOverviewModel(
    overviewWith({ impactSeverity: 'high', impactCoverage: 'partial' }),
    { status: 'idle' }
  );

  assert.equal(model.assessment.title, 'High-impact change');
  assert.equal(model.assessment.tone, 'danger');
  assert.equal(model.assessment.impactLine, 'Blast radius impact: high (based on partial context)');

});


test('M1: transitive blockers are shown on the heading and blocker tile', () => {

  const model = buildOverviewModel(
    overviewWith({ impactSeverity: 'medium', impactCoverage: 'complete', transitiveBlockers: 2 }),
    { status: 'idle' }
  );

  assert.equal(model.assessment.title, 'Transitive blockers identified');
  assert.equal(model.assessment.impactLine, 'Blast radius impact: medium');
  assert.equal(metric(model, 'blockers').description, 'Nothing blocks this change · 2 open transitive');

});


test('Without M1 there is no impact line', () => {

  const model = buildOverviewModel(overviewWith({}), { status: 'idle' });

  assert.equal(model.assessment.impactLine, null);
  assert.equal(metric(model, 'blockers').description, 'Nothing blocks this change');

});
