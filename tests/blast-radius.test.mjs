import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeBlastRadius } from '../src/modules/blast-radius/index.js';

import {
  classifyDependencyLink,
  DEPENDENCY_KIND
} from '../src/modules/blast-radius/rules/link-semantics.js';

import {
  resolveWorkState,
  prerequisiteSeverity,
  dependentSeverity,
  parseServiceTier,
  serviceSeverity,
  overallSeverity
} from '../src/modules/blast-radius/rules/severity-rules.js';

import { validateModuleResult } from '../src/shared/contracts/module-result.js';

import {
  buildFixtureSnapshot,
  SERVICE_A,
  SERVICE_B,
  SERVICE_C,
  PR_1,
  PR_UNRELATED,
  REPO_1
} from './fixtures/blast-radius.fixture.mjs';


function analyze(snapshot = buildFixtureSnapshot()) {
  return analyzeBlastRadius({
    snapshot,
    snapshotId: 'snapshot-001'
  });
}

const finding = (result, id) =>
  result.findings.find(item => item.id === id);

const blocker = (result, key) =>
  result.data.blockers.find(item => item.key === key);

const dependent = (result, key) =>
  result.data.dependents.find(item => item.key === key);

const traversedIssue = (snapshot, key) =>
  snapshot.context.dependencyTraversal.issues.find(issue => issue.key === key);


// --------------------------------------------------------------------
// Link semantics
// --------------------------------------------------------------------

test('Classifies "is blocked by" as the target gating the source', () => {
  assert.deepEqual(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', type: 'Blocks', relationship: 'is blocked by', direction: 'inward' }),
    { prerequisiteKey: 'B', dependentKey: 'A', kind: DEPENDENCY_KIND.BLOCKS }
  );
});

test('Classifies "blocks" as the source gating the target', () => {
  assert.deepEqual(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', type: 'Blocks', relationship: 'blocks', direction: 'outward' }),
    { prerequisiteKey: 'A', dependentKey: 'B', kind: DEPENDENCY_KIND.BLOCKS }
  );
});

test('Classifies dependency phrases', () => {
  assert.deepEqual(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', relationship: 'depends on' }),
    { prerequisiteKey: 'B', dependentKey: 'A', kind: DEPENDENCY_KIND.DEPENDS_ON }
  );

  assert.deepEqual(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', relationship: 'is depended on by' }),
    { prerequisiteKey: 'A', dependentKey: 'B', kind: DEPENDENCY_KIND.DEPENDS_ON }
  );
});

test('Uses Blocks link direction only when the phrase is missing', () => {
  assert.deepEqual(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', type: 'Blocks', relationship: null, direction: 'inward' }),
    { prerequisiteKey: 'B', dependentKey: 'A', kind: DEPENDENCY_KIND.BLOCKS }
  );

  assert.equal(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', type: 'Blocks', relationship: null, direction: null }),
    null
  );
});

test('Never treats non-dependency links as dependencies', () => {
  for (const relationship of ['relates to', 'duplicates', 'is cloned by', 'causes', '']) {
    assert.equal(
      classifyDependencyLink({ sourceKey: 'A', targetKey: 'B', type: 'Relates', relationship }),
      null,
      relationship
    );
  }

  assert.equal(
    classifyDependencyLink({ sourceKey: 'A', targetKey: 'A', relationship: 'blocks' }),
    null
  );
});


// --------------------------------------------------------------------
// Severity rules
// --------------------------------------------------------------------

test('Resolves work state from status category only', () => {
  assert.equal(resolveWorkState({ statusCategory: 'done', status: 'Open' }), 'resolved');
  assert.equal(resolveWorkState({ statusCategory: 'indeterminate' }), 'unresolved');
  assert.equal(resolveWorkState({ statusCategory: 'new' }), 'unresolved');
  assert.equal(resolveWorkState({ status: 'Done' }), 'unknown');
  assert.equal(resolveWorkState({ statusCategory: 'done', collectionStatus: 'failed' }), 'unknown');
  assert.equal(resolveWorkState(null), 'unknown');
});

test('Applies prerequisite and dependent severity tables', () => {
  assert.equal(prerequisiteSeverity({ state: 'unresolved', hops: 1 }), 'high');
  assert.equal(prerequisiteSeverity({ state: 'unresolved', hops: 2, chainResolved: false }), 'medium');
  assert.equal(prerequisiteSeverity({ state: 'unresolved', hops: 2, chainResolved: true }), 'low');
  assert.equal(prerequisiteSeverity({ state: 'unknown', hops: 3 }), 'unknown');
  assert.equal(prerequisiteSeverity({ state: 'resolved', hops: 1 }), null);

  assert.equal(dependentSeverity({ state: 'unresolved', hops: 1 }), 'medium');
  assert.equal(dependentSeverity({ state: 'unresolved', hops: 2 }), 'low');
  assert.equal(dependentSeverity({ state: 'unknown', hops: 1 }), 'unknown');
  assert.equal(dependentSeverity({ state: 'resolved', hops: 1 }), null);
});

test('Parses service tiers and applies service severity', () => {
  assert.equal(parseServiceTier({ metadataStatus: 'collected', tier: 1 }), 1);
  assert.equal(parseServiceTier({ metadataStatus: 'collected', tier: 'Tier 2' }), 2);
  assert.equal(parseServiceTier({ metadataStatus: 'collected', tier: null }), null);
  assert.equal(parseServiceTier({ metadataStatus: 'unavailable', tier: 1 }), null);

  assert.equal(serviceSeverity({ tier: 1, classification: 'inferred' }), 'high');
  assert.equal(serviceSeverity({ tier: 3, classification: 'inferred' }), 'medium');
  assert.equal(serviceSeverity({ tier: 1, classification: 'potential' }), 'medium');
  assert.equal(serviceSeverity({ tier: 2, classification: 'potential' }), 'low');
  assert.equal(serviceSeverity({ tier: null, classification: 'inferred' }), 'unknown');
});

test('Overall severity never reports missing data as safe', () => {
  assert.equal(overallSeverity([{ severity: 'medium' }, { severity: 'high' }], false), 'high');
  assert.equal(overallSeverity([{ severity: 'informational' }], false), 'low');
  assert.equal(overallSeverity([], false), 'low');
  assert.equal(overallSeverity([], true), 'unknown');
  assert.equal(overallSeverity([{ severity: 'unknown' }, { severity: 'informational' }], false), 'unknown');
});


// --------------------------------------------------------------------
// Full analysis on the fixture scenario
// --------------------------------------------------------------------

test('Produces a valid, completed M1 module result', () => {
  const result = analyze();

  assert.equal(validateModuleResult(result).valid, true);
  assert.equal(result.module, 'M1');
  assert.equal(result.snapshotId, 'snapshot-001');
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.limitations, []);
  assert.equal(result.summary.impactSeverity, 'high');
  assert.equal(result.summary.coverage, 'complete');
});

test('Identifies direct blockers from explicit links', () => {
  const result = analyze();

  for (const key of ['CL-2', 'CL-5']) {
    const item = blocker(result, key);

    assert.equal(item.direct, true);
    assert.equal(item.state, 'unresolved');
    assert.equal(item.severity, 'high');

    const entry = finding(result, `m1:prerequisite:${key}`);

    assert.equal(entry.severity, 'high');
    assert.equal(entry.classification, 'explicit');
    assert.equal(entry.category, 'direct-blocker');
  }

  assert.ok(
    finding(result, 'm1:prerequisite:CL-2').evidenceRefs.includes('evidence:jira-link:1002')
  );
});

test('Identifies transitive blockers with their full path and evidence', () => {
  const result = analyze();
  const item = blocker(result, 'CL-7');

  assert.equal(item.direct, false);
  assert.equal(item.hops, 2);
  assert.deepEqual(item.path, ['CL-1', 'CL-2', 'CL-7']);
  assert.deepEqual(item.linkIds, ['1002', '1007']);

  const entry = finding(result, 'm1:prerequisite:CL-7');

  assert.equal(entry.severity, 'medium');
  assert.deepEqual(entry.entityIds, ['issue:CL-1', 'issue:CL-2', 'issue:CL-7']);
  assert.deepEqual(
    entry.evidenceRefs,
    ['evidence:jira-link:1002', 'evidence:jira-link:1007', 'evidence:jira-issue:CL-7']
  );
});

test('Identifies direct and transitive dependents', () => {
  const result = analyze();

  assert.equal(dependent(result, 'CL-6').direct, true);
  assert.equal(finding(result, 'm1:dependent:CL-6').severity, 'medium');

  assert.deepEqual(dependent(result, 'CL-8').path, ['CL-1', 'CL-6', 'CL-8']);
  assert.equal(finding(result, 'm1:dependent:CL-8').severity, 'low');
});

test('Never turns "relates to" links into blockers or dependents', () => {
  const result = analyze();

  for (const key of ['CL-3', 'CL-4']) {
    assert.equal(blocker(result, key), undefined);
    assert.equal(dependent(result, key), undefined);
    assert.equal(finding(result, `m1:prerequisite:${key}`), undefined);
  }
});

test('A shared assignee alone never places work in the blast radius', () => {
  const result = analyze();
  const serialized = JSON.stringify(result);

  assert.equal(serialized.includes('CL-42'), false);
  assert.equal(result.graphOverlay.highlightedNodeIds.includes('issue:CL-42'), false);
});

test('Infers services through linked incidents and propagates through Assets', () => {
  const result = analyze();
  const services = new Map(result.data.services.map(service => [service.id, service]));

  const gateway = services.get(SERVICE_A);
  assert.equal(gateway.classification, 'inferred');
  assert.equal(gateway.tier, 1);
  assert.equal(gateway.severity, 'high');
  assert.deepEqual(gateway.incidentKeys, ['CLOPS-1']);

  const checkout = services.get(SERVICE_B);
  assert.equal(checkout.classification, 'potential');
  assert.deepEqual(checkout.propagatedFrom, { id: SERVICE_A, name: 'Payment Gateway' });
  assert.equal(checkout.severity, 'low');

  const ledger = services.get(SERVICE_C);
  assert.equal(ledger.classification, 'potential');
  assert.equal(ledger.propagatedFrom, null);
  assert.equal(ledger.severity, 'low');

  assert.deepEqual(
    finding(result, `m1:service:${SERVICE_B}`).evidenceRefs[0],
    `evidence:assets-dependency:${JSON.stringify([SERVICE_B, SERVICE_A, 'DEPENDS_ON'])}`
  );

  assert.equal(result.summary.services.critical, 1);
});

test('Reports the code, documentation, component and release footprint', () => {
  const result = analyze();
  const { footprint } = result.data;

  assert.deepEqual(footprint.pullRequests.map(pr => pr.id), [PR_1]);
  assert.equal(JSON.stringify(footprint).includes(PR_UNRELATED), false);
  assert.deepEqual(footprint.repositories.map(repository => repository.id), [REPO_1]);
  assert.deepEqual(footprint.documents.map(document => document.id), ['500']);
  assert.deepEqual(footprint.components.map(component => component.id), ['c1']);
  assert.deepEqual(footprint.releases.map(release => release.id), ['v1']);

  for (const id of [
    'm1:footprint:code',
    'm1:footprint:documentation',
    'm1:footprint:components',
    'm1:footprint:release'
  ]) {
    assert.equal(finding(result, id).severity, 'informational');
  }
});

test('Lists stakeholders of impacted work only', () => {
  const result = analyze();

  assert.deepEqual(
    result.data.stakeholders.map(person => person.accountId),
    ['acc-dev', 'acc-other']
  );
});

test('Graph overlay only references entities and relationships in the M0 graph', () => {
  const snapshot = buildFixtureSnapshot();
  const result = analyze(snapshot);
  const overlay = result.graphOverlay;

  const nodeIds = new Set(snapshot.graph.nodes.map(node => node.id));
  const edgeIds = new Set(snapshot.graph.edges.map(edge => edge.id));

  assert.equal(overlay.rootNodeId, 'issue:CL-1');

  for (const id of overlay.highlightedNodeIds) assert.ok(nodeIds.has(id), id);
  for (const id of overlay.highlightedEdgeIds) assert.ok(edgeIds.has(id), id);
  for (const annotation of overlay.annotations) assert.ok(nodeIds.has(annotation.nodeId));

  for (const path of overlay.paths) {
    assert.equal(path.complete, true, path.id);
  }

  for (const item of result.findings) {
    for (const id of item.entityIds) assert.ok(nodeIds.has(id), id);
  }
});

test('Blocker paths highlight the exact Jira link edges', () => {
  const snapshot = buildFixtureSnapshot();
  const result = analyze(snapshot);

  const path = result.graphOverlay.paths.find(item => item.id === 'path:prerequisite:CL-7');
  const edges = path.edgeIds.map(id => snapshot.graph.edges.find(edge => edge.id === id));

  assert.deepEqual(
    edges.map(edge => edge.evidence[0].reference).sort(),
    ['1002', '1007']
  );

  // Ownership edges are never part of the overlay.
  const ownership = snapshot.graph.edges
    .filter(edge => edge.type === 'ASSIGNED_TO')
    .map(edge => edge.id);

  for (const id of ownership) {
    assert.equal(result.graphOverlay.highlightedEdgeIds.includes(id), false);
  }
});

test('Annotates each highlighted node once with its roles', () => {
  const result = analyze();
  const ids = result.graphOverlay.annotations.map(item => item.nodeId);

  assert.equal(new Set(ids).size, ids.length);

  const byId = new Map(result.graphOverlay.annotations.map(item => [item.nodeId, item]));

  assert.deepEqual(byId.get('issue:CL-1').roles, ['change']);
  assert.deepEqual(byId.get('issue:CL-2').roles, ['direct-blocker']);
  assert.deepEqual(byId.get('issue:CLOPS-1').roles, ['path']);
  assert.equal(byId.get(`service:${SERVICE_A}`).severity, 'high');
});


// --------------------------------------------------------------------
// Resolved, unknown and incomplete data
// --------------------------------------------------------------------

test('Resolved blockers produce no finding and weaken chains through them', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    const issue = traversedIssue(raw, 'CL-2');
    issue.statusCategory = 'done';
    issue.status = 'Done';
  });

  const result = analyze(snapshot);

  assert.equal(blocker(result, 'CL-2').state, 'resolved');
  assert.equal(finding(result, 'm1:prerequisite:CL-2'), undefined);

  assert.equal(blocker(result, 'CL-7').chainResolved, true);
  assert.equal(finding(result, 'm1:prerequisite:CL-7').severity, 'low');
});

test('Unretrievable blocker details are unknown, never safe', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    const issue = traversedIssue(raw, 'CL-5');
    issue.collectionStatus = 'failed';
    issue.statusCategory = undefined;
  });

  const result = analyze(snapshot);

  assert.equal(finding(result, 'm1:prerequisite:CL-5').severity, 'unknown');
  assert.equal(result.status, 'partial');
  assert.equal(result.summary.unknownFactors, 1);

  const limitation = result.limitations.find(item => item.code === 'ISSUE_DETAILS_UNAVAILABLE');
  assert.deepEqual(limitation.references, ['CL-5']);
});

test('Falls back to direct links when traversal is unavailable', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.context.dependencyTraversal = null;
    raw.sources.dependencyTraversal = { status: 'failed' };
  });

  const result = analyze(snapshot);

  // Direct links survive, but their status cannot be verified.
  assert.equal(finding(result, 'm1:prerequisite:CL-2').severity, 'unknown');
  assert.equal(finding(result, 'm1:prerequisite:CL-5').severity, 'unknown');
  assert.equal(finding(result, 'm1:dependent:CL-6').severity, 'unknown');

  // Transitive items are not invented.
  assert.equal(blocker(result, 'CL-7'), undefined);

  assert.equal(result.status, 'partial');
  assert.ok(result.limitations.some(item => item.code === 'DEPENDENCY_TRAVERSAL_UNAVAILABLE'));
  assert.equal(validateModuleResult(result).valid, true);
});

test('Reports traversal truncation as a limitation', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.context.dependencyTraversal.statistics.truncated = true;
  });

  const result = analyze(snapshot);

  assert.ok(result.limitations.some(item => item.code === 'TRAVERSAL_LIMIT_REACHED'));
  assert.equal(result.summary.coverage, 'partial');
});

test('Unknown service tier yields unknown severity and a limitation', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    const service = raw.context.jiraServiceManagement.services
      .find(item => item.id === SERVICE_A);

    service.tier = null;
  });

  const result = analyze(snapshot);

  assert.equal(finding(result, `m1:service:${SERVICE_A}`).severity, 'unknown');

  const limitation = result.limitations.find(item => item.code === 'SERVICE_TIER_UNAVAILABLE');
  assert.deepEqual(limitation.references, [SERVICE_A]);
});

test('Reports unavailable service context without inventing services', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.context.jiraServiceManagement = null;
    raw.sources.jiraServiceManagement = { status: 'failed' };
  });

  const result = analyze(snapshot);

  assert.deepEqual(result.data.services, []);
  assert.ok(result.limitations.some(item => item.code === 'SERVICE_CONTEXT_UNAVAILABLE'));
});

test('Reports incomplete development and documentation context', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.sources.developmentContext = { status: 'partial' };
    raw.sources.confluence = { status: 'unavailable' };
  });

  const result = analyze(snapshot);
  const codes = result.limitations.map(item => item.code);

  assert.ok(codes.includes('DEVELOPMENT_CONTEXT_INCOMPLETE'));
  assert.ok(codes.includes('DOCUMENTATION_CONTEXT_INCOMPLETE'));
});

test('Terminates on dependency cycles', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    // CL-7 is blocked by CL-1, while CL-2 (and so CL-1) is blocked by CL-7.
    raw.context.dependencyTraversal.relationships.push({
      id: 'jira-link:1099',
      linkId: '1099',
      sourceKey: 'CL-7',
      targetKey: 'CL-1',
      type: 'Blocks',
      relationship: 'is blocked by',
      direction: 'inward'
    });
  });

  const result = analyze(snapshot);

  assert.equal(blocker(result, 'CL-7').hops, 2);
  assert.equal(dependent(result, 'CL-7').hops, 1);
  assert.equal(validateModuleResult(result).valid, true);
});

test('A change with no impact in complete context is low severity', () => {
  const snapshot = buildFixtureSnapshot(raw => {
    raw.context.jira.relationships.linkedIssues = [];
    raw.context.jira.components = [];
    raw.context.jira.releases.fixVersions = [];
    raw.context.dependencyTraversal.issues = raw.context.dependencyTraversal.issues.slice(0, 1);
    raw.context.dependencyTraversal.relationships = [];
    raw.context.jiraServiceManagement.incidents = [];
    raw.context.jiraServiceManagement.services = [];
    raw.context.jiraServiceManagement.serviceDependencies.relationships = [];
    raw.context.developmentContext.pullRequests = [];
    raw.context.developmentContext.repositories = [];
    raw.context.confluence.documents = [];
  });

  const result = analyze(snapshot);

  assert.deepEqual(result.findings, []);
  assert.equal(result.status, 'completed');
  assert.equal(result.summary.impactSeverity, 'low');
});


// --------------------------------------------------------------------
// Integrity
// --------------------------------------------------------------------

test('Does not modify the context snapshot', () => {
  const snapshot = buildFixtureSnapshot();
  const before = JSON.stringify(snapshot);

  analyze(snapshot);

  assert.equal(JSON.stringify(snapshot), before);
});

test('Produces deterministic results', () => {
  const strip = result => ({ ...result, metadata: { ...result.metadata, generatedAt: null } });

  assert.deepEqual(strip(analyze()), strip(analyze()));
});

test('Rejects snapshots without a root issue', () => {
  assert.throws(
    () => analyzeBlastRadius({ snapshot: { context: {} }, snapshotId: 'x' }),
    /root Jira issue/
  );
});
