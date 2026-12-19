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

test('an explicitly linked incident is found even when 50+ newer incidents exist', async () => {
  const { snapshot, site } = await discover();
  const jsm = snapshot.context.jiraServiceManagement;

  assert.ok(jsm.incidents.some(incident => incident.key === 'CLOPS-7'));
  assert.equal(jsm.coverage.searchStrategy, 'targeted');

  const jql = site.incidentQueries[0];
  assert.match(jql, /issue in linkedIssues\("CL-1"\)/);
  assert.match(jql, /issue in linkedIssues\("CL-2"\)/);
  assert.match(jql, /labels in \("payments", "timeout"\)/);
  // Unrelated recent incidents are not pulled in.
  assert.equal(jsm.incidents.length, 1);
});

test('incident search falls back to recent incidents when targeted JQL is rejected', async () => {
  const site = createSite();
  const routes = site.routes();
  routes.unshift(['/rest/api/3/search/jql', request => {
    const body = JSON.parse(request.options.body);
    if (body.jql.includes('linkedIssues')) {
      return { ok: false, status: 400, json: async () => ({}), text: async () => '' };
    }
    return undefined;
  }]);

  installForge(routes);
  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);
  const jsm = snapshot.context.jiraServiceManagement;

  assert.equal(jsm.coverage.searchStrategy, 'recent');
  assert.ok(snapshot.warnings.some(w => w.code === 'TARGETED_SEARCH_FALLBACK'));
  // The recent window misses the old linked incident, which is exactly why
  // the targeted search is preferred.
  assert.equal(jsm.incidents.some(incident => incident.key === 'CLOPS-7'), false);
});

test('targeted incident JQL skips traversed issues that failed to load', async () => {
  const { selectSearchKeys, buildTargetedIncidentJql } = await import(
    '../src/modules/context-discovery/adapters/jsm.adapter.js'
  );

  const keys = selectSearchKeys(
    { issue: { key: 'CL-1' } },
    {
      issues: [
        { key: 'CL-1', collectionStatus: 'collected' },
        { key: 'CL-2', collectionStatus: 'collected' },
        { key: 'SECRET-9', collectionStatus: 'failed' },
        { key: 'bad key"', collectionStatus: 'collected' }
      ]
    }
  );

  assert.deepEqual(keys, ['CL-1', 'CL-2']);
  assert.equal(
    buildTargetedIncidentJql('CLOPS', keys, []),
    'project = "CLOPS" AND issuetype = "[System] Incident" AND ' +
      '(issue in linkedIssues("CL-1") OR issue in linkedIssues("CL-2") OR key in ("CL-1", "CL-2")) ' +
      'ORDER BY updated DESC'
  );
});

test('Confluence search uses exact phrases and page labels', async () => {
  const { snapshot, site } = await discover();
  const cql = snapshot.context.confluence.search.cql;

  assert.equal(
    cql,
    'type = page AND (text ~ "\\"CL-1\\"" OR text ~ "\\"payments\\"" OR ' +
      'text ~ "\\"timeout\\"" OR label in ("payments", "timeout"))'
  );
  assert.ok(site.confluenceQueries[0].includes('text ~ "\\"CL-1\\""'));
});

test('pages linked from the Jira issue are collected as explicit evidence', async () => {
  const { snapshot } = await discover();
  const documents = snapshot.context.confluence.documents;
  const runbook = documents.find(doc => doc.id === '777');

  assert.ok(runbook, 'remote-linked page collected even though search missed it');
  assert.equal(runbook.explicitlyLinked, true);
  assert.equal(runbook.explicitIssueMention, true);
  assert.equal(runbook.relationship, 'DOCUMENT_MENTIONS_ISSUE');
  assert.equal(runbook.evidence.discoveryMethod, 'jira_remote_link');
  assert.equal(documents[0].id, '777', 'linked page ranks first');
  assert.equal(snapshot.context.confluence.search.linkedPages, 1);

  const edge = snapshot.graph.edges.find(e => e.target === 'document:confluence:777');
  assert.equal(edge.label, 'Mentioned in document');
});

test('Confluence excludes unrelated whole-word false matches', async () => {
  const site = createSite();

  site.issues['CL-1'].fields.labels = ['api'];

  site.pages['701'].text =
    'A rapid guide. See CL-12 for details.';

  const { snapshot } = await discover(site);

  assert.ok(
    !snapshot.context.confluence.documents.some(
      doc => doc.id === '701'
    )
  );

  assert.ok(
    !snapshot.graph.nodes.some(
      node => node.id === 'document:confluence:701'
    )
  );
});

test('Confluence term matching treats hyphens and underscores as part of a word', async () => {
  const { containsWholeTerm } = await import(
    '../src/modules/context-discovery/adapters/confluence.adapter.js'
  );

  assert.equal(containsWholeTerm('A rapid guide', 'api'), false);
  assert.equal(containsWholeTerm('See CL-12 for details', 'CL-1'), false);
  assert.equal(containsWholeTerm('Notes for CL-1', 'CL-1'), true);
  assert.equal(containsWholeTerm('payments_timeout', 'timeout'), false);
  assert.equal(containsWholeTerm('the payment timeout guide', 'timeout'), true);
});


test('Confluence retains contextually relevant unlinked pages', async () => {
  const site = createSite();

  site.pages['701'].title =
    'Payment gateway recovery guide';

  site.pages['701'].text =
    'Checkout timeout recovery and retries.';

  const { snapshot } = await discover(site);

  const document =
    snapshot.context.confluence.documents.find(
      doc => doc.id === '701'
    );

  assert.ok(document);

  assert.equal(
    document.relationship,
    'POTENTIALLY_RELATED_DOCUMENT'
  );
});

test('Confluence hides an inaccessible page and reports a safe limitation', async () => {
  const site = createSite();

  // Make page 701 relevant so it would be included if it could be read.
  site.pages['701'].title = 'Payment gateway recovery guide';
  site.pages['701'].text = 'Checkout timeout recovery and retries.';

  const routes = [
    [/^\/wiki\/api\/v2\/pages\/701/, () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
      text: async () => ''
    })],
    ...site.routes()
  ];

  installForge(routes);

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.ok(
    !snapshot.context.confluence.documents.some(doc => doc.id === '701'),
    'inaccessible page is not exposed'
  );
  assert.ok(
    !snapshot.graph.nodes.some(node => node.id === 'document:confluence:701'),
    'inaccessible page is not added to the graph'
  );
  assert.equal(snapshot.sources.confluence.status, 'partial');

  const warning = snapshot.warnings.find(
    item => item.code === 'PAGE_COLLECTION_FAILED'
  );

  assert.ok(warning);
  assert.equal(
    warning.message,
    'A Confluence page could not be read and was not included.'
  );
  assert.doesNotMatch(warning.message, /403|701/);

  // The accessible page is still collected.
  assert.ok(
    snapshot.context.confluence.documents.some(doc => doc.id === '700')
  );
});

test('a remote link failure only adds a warning', async () => {
  const site = createSite();
  const routes = site.routes();
  routes.unshift([/\/remotelink/, { ok: false, status: 403, json: async () => ({}), text: async () => '' }]);

  installForge(routes);
  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.context.confluence.status, 'partial');
  assert.ok(snapshot.context.confluence.documents.some(doc => doc.id === '700'));
  assert.ok(snapshot.warnings.some(w => w.code === 'REMOTE_LINK_COLLECTION_FAILED'));
});

test('confluencePageIdFromUrl understands classic and modern page URLs', async () => {
  const { confluencePageIdFromUrl } = await import(
    '../src/modules/context-discovery/adapters/confluence.adapter.js'
  );

  assert.equal(confluencePageIdFromUrl('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=123'), '123');
  assert.equal(confluencePageIdFromUrl('https://x.atlassian.net/wiki/spaces/ENG/pages/456/Runbook'), '456');
  assert.equal(confluencePageIdFromUrl('https://example.com/page'), null);
  assert.equal(confluencePageIdFromUrl(undefined), null);
});

test('pull requests on subtasks are part of the development context', async () => {
  const { snapshot } = await discover();
  const development = snapshot.context.developmentContext;

  const subtaskPr = development.pullRequests.find(pr => pr.id === 'ari:pr/3');
  assert.ok(subtaskPr, 'subtask PR collected');
  assert.deepEqual(subtaskPr.linkedIssues, ['CL-3']);

  assert.ok(snapshot.graph.edges.some(edge =>
    edge.source === 'issue:CL-3' && edge.target === 'external:ari:pr/3'
  ));
});

test('incidents linked to a subtask are discovered', async () => {
  const site = createSite();
  site.incidentPool.push({
    id: '20009',
    key: 'CLOPS-9',
    fields: {
      summary: 'Retry storm',
      issuetype: { name: '[System] Incident' },
      status: { name: 'Resolved', statusCategory: { key: 'done' } },
      project: { key: 'CLOPS' },
      labels: [],
      updated: '2026-01-01T00:00:00.000+0000',
      issuelinks: [{ id: '900', type: { outward: 'causes', inward: 'is caused by' }, outwardIssue: { key: 'CL-3' } }]
    }
  });

  const { snapshot } = await discover(site);
  const incident = snapshot.context.jiraServiceManagement.incidents.find(i => i.key === 'CLOPS-9');

  assert.ok(incident, 'subtask incident found');
  assert.deepEqual(incident.linkedIssues, ['CL-3']);
  assert.equal(incident.discovery.relationship, 'EXPLICIT_INCIDENT_LINK');
});

test('root pull requests stay in the graph when development discovery fails', async () => {
  const { buildContextGraph } = await import(
    '../src/modules/context-discovery/graph/graph-builder.js'
  );

  const { snapshot } = await discover();

  snapshot.context.developmentContext = {
    status: 'failed',
    pullRequests: [],
    repositories: []
  };

  const graph = buildContextGraph(snapshot);

  assert.ok(graph.nodes.some(node => node.id === 'external:ari:pr/1'));
  assert.ok(graph.edges.some(edge =>
    edge.source === 'issue:CL-1' &&
    edge.target === 'external:ari:pr/1' &&
    edge.type === 'LINKED_PULL_REQUEST'
  ));
});

test('pull requests are not duplicated between issue graph and development context', async () => {
  const { snapshot } = await discover();
  const prEdges = snapshot.graph.edges.filter(edge =>
    edge.source === 'issue:CL-1' && edge.target === 'external:ari:pr/1'
  );

  assert.equal(prEdges.length, 1);
  assert.equal(prEdges[0].evidence.length, 1);
});

test('incident evidence is merged onto the existing Jira link edge', async () => {
  const { snapshot } = await discover();
  const between = snapshot.graph.edges.filter(edge =>
    [edge.source, edge.target].includes('issue:CL-1') &&
    [edge.source, edge.target].includes('issue:CLOPS-7')
  );

  assert.equal(between.length, 1, 'no duplicate LINKED_INCIDENT edge');
  assert.deepEqual(
    between[0].evidence.map(e => e.source),
    ['jira', 'jiraServiceManagement']
  );
  assert.equal(
    snapshot.graph.nodes.find(node => node.id === 'issue:CLOPS-7').type,
    'INCIDENT'
  );
});

test('snapshot status reflects source coverage instead of always being partial', async () => {
  // Default site: Assets has no workspace, so JSM is partial.
  const { snapshot: partial } = await discover();
  assert.equal(partial.sources.jiraServiceManagement.status, 'partial');
  assert.equal(partial.status, 'partial');

  // Without affected services every source is fully collected.
  const site = createSite();
  site.issues['CLOPS-7'].fields.customfield_affected = [];

  const { snapshot: complete } = await discover(site);
  assert.equal(complete.status, 'collected');
});

test('incident search is not limited to a hard-coded project', async () => {
  const { site } = await discover();

  assert.ok(site.incidentQueries.length > 0);

  for (const jql of site.incidentQueries) {
    assert.doesNotMatch(jql, /project\s*=/);
    assert.match(jql, /issuetype = "\[System\] Incident"/);
  }
});

test('incident search uses the incident issue types that exist on the site', async () => {
  const site = createSite();

  const routes = [
    ['/rest/api/3/issuetype', () => new Response(JSON.stringify([
      { id: '1', name: 'Story' },
      { id: '2', name: '[System] Incident' },
      { id: '3', name: 'Incident' },
      { id: '4', name: '[System] Post-incident review' }
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } })],
    ...site.routes()
  ];

  installForge(routes);

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);
  const jsm = snapshot.context.jiraServiceManagement;

  assert.deepEqual(jsm.coverage.incidentIssueTypes, ['Incident', '[System] Incident']);
  assert.equal(jsm.coverage.projectKey, null);
  assert.match(
    site.incidentQueries[0],
    /issuetype in \("Incident", "\[System\] Incident"\)/
  );
  assert.ok(jsm.incidents.some(incident => incident.key === 'CLOPS-7'));
});

test('a site without an incident issue type reports it instead of failing', async () => {
  const site = createSite();

  const routes = [
    ['/rest/api/3/issuetype', () => new Response(JSON.stringify([
      { id: '1', name: 'Story' },
      { id: '2', name: 'Bug' }
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } })],
    ...site.routes()
  ];

  installForge(routes);

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);
  const jsm = snapshot.context.jiraServiceManagement;

  assert.equal(site.incidentQueries.length, 0);
  assert.deepEqual(jsm.incidents, []);
  assert.ok(
    snapshot.warnings.some(warning => warning.code === 'INCIDENT_TYPE_UNAVAILABLE')
  );
});

test('a bounded Confluence search is coverage, not a partial collection', async () => {
  const site = createSite();

  const routes = [
    ['/wiki/rest/api/search', () => new Response(JSON.stringify({
      results: site.confluenceSearchResults,
      totalSize: 37,
      _links: { next: '/wiki/rest/api/search?cursor=abc' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })],
    ...site.routes()
  ];

  installForge(routes);

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);

  assert.equal(snapshot.context.confluence.search.truncated, true);
  assert.equal(snapshot.context.confluence.search.totalMatches, 37);
  assert.equal(snapshot.sources.confluence.status, 'collected');
  assert.ok(!snapshot.warnings.some(warning =>
    warning.source === 'confluence' && warning.code === 'PARTIAL_COLLECTION'
  ));
});

test('incidents named in the change documentation are included as potentially related', async () => {
  const site = createSite();

  // A postmortem found for the change reviews incident CLOPS-300, which is
  // not linked to any connected issue. A Story key on the page is ignored.
  site.pages['700'].text =
    'Postmortem for CL-1. Incident CLOPS-300 doubled charges. See also CL-99.';

  site.issues['CLOPS-300'] = {
    id: '30300',
    key: 'CLOPS-300',
    fields: {
      summary: 'Duplicate charges in checkout',
      issuetype: { name: '[System] Incident' },
      status: { name: 'Resolved', statusCategory: { key: 'done' } },
      project: { key: 'CLOPS' },
      labels: [],
      issuelinks: []
    }
  };

  site.issues['CL-99'] = {
    id: '10099',
    key: 'CL-99',
    fields: {
      summary: 'Unrelated story',
      issuetype: { name: 'Story' },
      status: { name: 'Done', statusCategory: { key: 'done' } },
      project: { key: 'CL' },
      labels: [],
      issuelinks: []
    }
  };

  installForge(site.routes());

  const snapshot = await contextDiscoveryService.discover('CL-1', CLOUD_ID);
  const jsm = snapshot.context.jiraServiceManagement;

  const incident = jsm.incidents.find(item => item.key === 'CLOPS-300');

  assert.ok(incident, 'documented incident collected');
  assert.equal(incident.discovery.relationship, 'POTENTIALLY_RELATED_INCIDENT');
  assert.deepEqual(incident.discovery.mentionedInDocuments, ['CL-1 investigation notes']);
  assert.equal(jsm.incidents.some(item => item.key === 'CL-99'), false);
  assert.equal(jsm.statistics.mentionedInDocumentation, 1);
  assert.equal(snapshot.validation.graphIntegrity, 'passed');
});
