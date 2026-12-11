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

function withLatency(routes, ms, tracker) {
  return routes.map(([matcher, responder]) => [
    matcher,
    async request => {
      tracker.inFlight += 1;
      tracker.max = Math.max(tracker.max, tracker.inFlight);
      await new Promise(resolve => setTimeout(resolve, ms));
      tracker.inFlight -= 1;
      return typeof responder === 'function' ? responder(request) : responder;
    }
  ]);
}

test('independent sources are collected concurrently', async () => {
  const site = createSite();
  const tracker = { inFlight: 0, max: 0 };

  installForge(withLatency(site.routes(), 15, tracker));

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.validation.graphIntegrity, 'passed');
  // Teamwork Graph, four issue-graph relationships, traversal and
  // Confluence all start together, plus issue and comments in parallel.
  assert.ok(tracker.max >= 6, `max in-flight was ${tracker.max}`);
});

test('a failing source degrades the snapshot without aborting discovery', async () => {
  const site = createSite();
  const routes = site.routes();
  routes.unshift(['/wiki/rest/api/search', () => { throw new Error('Confluence down'); }]);

  installForge(routes);
  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.sources.confluence.status, 'failed');
  assert.equal(snapshot.context.confluence, null);
  assert.ok(snapshot.warnings.some(w =>
    w.source === 'confluence' && w.code === 'COLLECTION_FAILED' && w.message === 'Confluence down'
  ));
  assert.equal(snapshot.sources.jiraServiceManagement.status !== 'failed', true);
  assert.equal(snapshot.context.dependencyTraversal.issues.length, 4);
});

test('comment retrieval failure does not block issue collection', async () => {
  const site = createSite();
  const routes = site.routes();
  routes.unshift([/\/comment/, { ok: false, status: 500, json: async () => ({}), text: async () => '' }]);

  installForge(routes);
  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.context.jira.issue.key, 'CL-1');
  assert.equal(snapshot.context.jira.comments.status, 'failed');
  assert.ok(snapshot.warnings.some(w => w.source === 'jira.comments'));
});
