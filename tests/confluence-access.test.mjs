/**
 * Confluence access failures (for example 403 when ChangeLens is not
 * connected to Confluence on the site) must degrade into plain-language
 * limitations, never raw HTTP errors.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { installForge, jsonResponse } from './helpers/forge-test-kit.mjs';
import { createSite, CLOUD_ID } from './helpers/m0-fixture.mjs';

import {
  describeConfluenceFailure,
  ConfluenceAccessError,
  CONFLUENCE_FAILURE
} from '../src/shared/utils/confluence-access.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';

const { contextDiscoveryService } = await import(
  '../src/modules/context-discovery/index.js'
);

const {
  createIncidentMemoryRequestHandler,
  analyzeIncidentMemory
} = await import('../src/modules/incident-memory/index.js');

const { PostmortemSearchAdapter } = await import(
  '../src/modules/incident-memory/adapters/postmortem-search.adapter.js'
);


test('describeConfluenceFailure maps statuses to plain language', () => {

  for (const status of [401, 403]) {
    const failure = describeConfluenceFailure(status, 'postmortems');
    assert.equal(failure.code, CONFLUENCE_FAILURE.ACCESS_DENIED);
    assert.equal(failure.status, status);
    assert.match(failure.message, /postmortems were not checked/);
    assert.match(failure.message, /not be connected to Confluence/);
    assert.doesNotMatch(failure.message, /\b40[13]\b/);
  }

  assert.equal(describeConfluenceFailure(404).code, CONFLUENCE_FAILURE.NOT_AVAILABLE);
  assert.equal(describeConfluenceFailure(429).code, CONFLUENCE_FAILURE.RATE_LIMITED);
  assert.equal(describeConfluenceFailure(500).code, CONFLUENCE_FAILURE.UNAVAILABLE);
  assert.equal(describeConfluenceFailure(undefined).status, null);

});


test('M0: a 403 from Confluence search becomes an "unavailable" source with a friendly warning', async () => {

  const site = createSite();
  const routes = site.routes();
  routes.unshift(['/wiki/rest/api/search', () => jsonResponse({ message: 'Forbidden' }, 403)]);

  installForge(routes);

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.sources.confluence.status, 'unavailable');
  assert.equal(snapshot.context.confluence.access.code, CONFLUENCE_FAILURE.ACCESS_DENIED);
  assert.equal(snapshot.context.confluence.access.httpStatus, 403);
  assert.deepEqual(snapshot.context.confluence.documents, []);

  const warning = snapshot.warnings.find(w => w.code === CONFLUENCE_FAILURE.ACCESS_DENIED);

  assert.ok(warning);
  assert.match(warning.message, /related documentation pages were not checked/);
  assert.ok(!snapshot.warnings.some(w => /Confluence search failed/.test(w.message)));

  // Other sources are unaffected.
  assert.equal(snapshot.validation.graphIntegrity, 'passed');
  assert.equal(snapshot.context.dependencyTraversal.issues.length, 4);

});


test('M2 adapter: a 403 postmortem search throws a ConfluenceAccessError', async () => {

  const adapter = new PostmortemSearchAdapter({
    requester: async () => ({ ok: false, status: 403, json: async () => ({}) })
  });

  await assert.rejects(
    () => adapter.search(['OPS-1']),
    error =>
      error instanceof ConfluenceAccessError &&
      error.code === CONFLUENCE_FAILURE.ACCESS_DENIED &&
      /postmortems were not checked/.test(error.message)
  );

});


function handlerFor(snapshot, adapter) {

  return createIncidentMemoryRequestHandler({
    snapshotRepository: {
      async getLatest() { return { snapshotId: TEST_SNAPSHOT_ID, snapshot }; },
      async get() { return null; }
    },
    postmortemSearchAdapter: adapter,
    logger: { warn() {}, error() {} }
  });

}


const request = {
  payload: {},
  context: { accountId: 'account-1', extension: { issue: { key: 'PAY-10' } } }
};


test('M2: a denied postmortem search is reported as a friendly limitation', async () => {

  const adapter = new PostmortemSearchAdapter({
    requester: async () => ({ ok: false, status: 403, json: async () => ({}) })
  });

  const response = await handlerFor(createSnapshot(), adapter)(request);

  assert.equal(response.success, true);

  const limitations = response.result.limitations;

  assert.ok(limitations.some(item => /postmortems were not checked/.test(item)));
  assert.ok(!limitations.some(item => /\b403\b|was failed/.test(item)));
  assert.equal(
    response.result.data.sourceCoverage.postmortemSearch.code,
    CONFLUENCE_FAILURE.ACCESS_DENIED
  );

});


test('M2: skips the postmortem search when M0 already found Confluence access denied', async () => {

  let called = false;

  const adapter = {
    async search() { called = true; return { status: 'collected', documents: [] }; }
  };

  const base = createSnapshot();

  const message = describeConfluenceFailure(403, 'related documentation pages').message;

  const snapshot = {
    ...base,
    sources: { ...base.sources, confluence: { status: 'unavailable' } },
    context: {
      ...base.context,
      confluence: {
        status: 'unavailable',
        reason: message,
        access: { code: CONFLUENCE_FAILURE.ACCESS_DENIED, httpStatus: 403 },
        documents: []
      }
    }
  };

  const response = await handlerFor(snapshot, adapter)(request);

  assert.equal(called, false);
  assert.equal(response.result.data.sourceCoverage.postmortemSearch.status, 'skipped');

  const limitations = response.result.limitations;

  // One plain explanation from M0, no duplicate postmortem-search failure.
  assert.ok(limitations.some(item => item.startsWith(message)));
  assert.ok(!limitations.some(item => /postmortem search did not complete/.test(item)));

});


test('M2: "not-required" postmortem search adds no limitation', () => {

  const result = analyzeIncidentMemory({
    snapshot: createSnapshot(),
    snapshotId: TEST_SNAPSHOT_ID,
    supplementalSearch: { status: 'not-required', searchedKeys: [], documentsFound: 0 }
  });

  assert.ok(!result.limitations.some(item => /postmortem search/i.test(item)));

});
