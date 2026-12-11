/**
 * End-to-end tests for Context Discovery (M0) against a scripted site.
 *
 * `@forge/api` is replaced by an in-memory stub (see helpers/), so the real
 * adapters, services and graph builder run exactly as they do in Forge.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { installForge } from './helpers/forge-test-kit.mjs';
import { createSite, CLOUD_ID } from './helpers/m0-fixture.mjs';

const { contextDiscoveryService } = await import(
  '../src/modules/context-discovery/index.js'
);

async function discover(site = createSite()) {
  const requests = installForge(site.routes());
  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);
  return { snapshot, requests, site };
}

test('discover builds a valid snapshot with the established contract', async () => {
  const { snapshot } = await discover();

  assert.equal(snapshot.schemaVersion, '1.0.0');
  assert.equal(snapshot.issueKey, 'CL-1');

  for (const key of [
    'jira',
    'teamworkGraph',
    'issueGraph',
    'dependencyTraversal',
    'confluence',
    'developmentContext',
    'jiraServiceManagement',
    'historicalKnowledge'
  ]) {
    assert.ok(key in snapshot.context, `context.${key} present`);
    assert.ok(snapshot.sources[key], `sources.${key} present`);
  }

  assert.equal(snapshot.validation.graphIntegrity, 'passed');
  assert.equal(snapshot.graph.rootId, 'issue:CL-1');
  assert.ok(Array.isArray(snapshot.warnings));
});

test('dependency traversal follows links two hops and dedupes reciprocal links', async () => {
  const { snapshot } = await discover();
  const traversal = snapshot.context.dependencyTraversal;

  const keys = traversal.issues.map(issue => issue.key).sort();
  assert.deepEqual(keys, ['CL-1', 'CL-2', 'CL-4', 'CLOPS-7']);

  const linkIds = traversal.relationships.map(link => link.linkId).sort();
  assert.deepEqual(linkIds, ['500', '501', '502']);

  assert.equal(
    traversal.issues.find(issue => issue.key === 'CL-4').depth,
    2
  );
});

test('linked incident is discovered with hydrated service metadata', async () => {
  const { snapshot } = await discover();
  const jsm = snapshot.context.jiraServiceManagement;

  assert.deepEqual(jsm.incidents.map(incident => incident.key), ['CLOPS-7']);
  assert.equal(jsm.incidents[0].discovery.relationship, 'EXPLICIT_INCIDENT_LINK');
  assert.equal(jsm.services[0].name, 'Checkout API');
});

test('historical knowledge returns resolved look-alike issues', async () => {
  const { snapshot } = await discover();

  assert.deepEqual(
    snapshot.context.historicalKnowledge.candidates.map(c => c.key),
    ['CL-90']
  );
});
