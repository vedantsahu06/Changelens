import test from 'node:test';

import assert from 'node:assert/strict';

import {
  RovoEvidenceSerializer
} from '../src/rovo/services/evidence-serializer.service.js';


const serializer =
  new RovoEvidenceSerializer();


function createSnapshot() {

  return {

    context: {

      jira: {

        issue: {

          id: '10001',

          key: 'CL-1',

          summary: 'Modify payment retry mechanism',

          description: 'Implement bounded payment retries.',

          status: 'To Do',

          priority: 'High'

        },

        people: {

          assignee: {
            displayName: 'Test Engineer'
          }

        },

        labels: ['backend', 'payments'],

        relationships: {
          linkedIssues: []
        }

      },

      dependencyTraversal: {

        status: 'collected',

        issues: [],

        statistics: {},

        warnings: []

      },

      jiraServiceManagement: {

        status: 'collected',

        incidents: [],

        services: [],

        statistics: {},

        serviceDependencies: {

          status: 'collected',

          relationships: []

        }

      },

      developmentContext: {

        status: 'collected',

        pullRequests: [],

        statistics: {}

      },

      confluence: {

        status: 'collected',

        documents: []

      },

      historicalKnowledge: {

        status: 'collected',

        candidates: []

      }

    },


    validation: {

      status: 'valid-with-limitations',

      graphIntegrity: 'passed',

      warnings: [],

      statistics: {

        collectedSources: 8,

        totalSources: 9

      }

    },


    sources: {

      jira: {
        status: 'collected'
      },

      bitbucket: {
        status: 'not_integrated'
      }

    },


    warnings: []

  };

}


test('Serializes root Jira issue information', () => {

  const result =
    serializer.serialize(createSnapshot());

  assert.equal(result.module, 'M0');

  assert.equal(result.issue.key, 'CL-1');

  assert.equal(result.issue.priority, 'High');

  assert.equal(
    result.issue.assignee,
    'Test Engineer'
  );

});


test('Preserves unavailable sources as null', () => {

  const snapshot = createSnapshot();

  snapshot.context.confluence = null;

  snapshot.context.jiraServiceManagement = null;

  snapshot.context.developmentContext = null;


  const result =
    serializer.serialize(snapshot);


  assert.equal(result.documentation, null);

  assert.equal(result.operationalContext, null);

  assert.equal(result.infrastructure, null);

  assert.equal(result.development, null);

});


test('Distinguishes empty collections from unavailable collections', () => {

  const snapshot = createSnapshot();

  const result =
    serializer.serialize(snapshot);


  assert.deepEqual(
    result.documentation.documents,
    []
  );

  assert.deepEqual(
    result.operationalContext.incidents,
    []
  );

  assert.deepEqual(
    result.historicalKnowledge.candidates,
    []
  );

});


test('Truncates oversized issue descriptions', () => {

  const snapshot = createSnapshot();

  snapshot.context.jira.issue.description =
    'A'.repeat(10000);


  const result =
    serializer.serialize(snapshot);


  assert.ok(

    result.issue.description.endsWith(
      '[Content truncated]'
    )

  );

  assert.ok(
    result.issue.description.length < 10000
  );

});


test('Truncates oversized Confluence content', () => {

  const snapshot = createSnapshot();

  snapshot.context.confluence.documents = [

    {

      id: 'doc-1',

      title: 'Payment architecture',

      content: 'A'.repeat(15000)

    }

  ];


  const result =
    serializer.serialize(snapshot);


  const document =
    result.documentation.documents[0];


  assert.ok(

    document.content.endsWith(
      '[Content truncated]'
    )

  );

  assert.ok(
    document.content.length < 15000
  );

});


test('Bounds excessive historical candidates', () => {

  const snapshot = createSnapshot();

  snapshot.context.historicalKnowledge.candidates =

    Array.from(
      { length: 30 },

      (_, index) => ({

        key: `CL-${index + 10}`,

        summary: 'Historical engineering issue'

      })

    );


  const result =
    serializer.serialize(snapshot);


  assert.equal(

    result.historicalKnowledge.candidates.length,

    15

  );


  assert.ok(

    result.serializationLimitations.some(

      limitation =>

        limitation.category ===
          'historicalCandidates' &&

        limitation.available === 30 &&

        limitation.included === 15

    )

  );

});


test('Bounds excessive dependency records', () => {

  const snapshot = createSnapshot();

  snapshot.context.dependencyTraversal.issues =

    Array.from(

      { length: 50 },

      (_, index) => ({

        key: `CL-${index + 1}`

      })

    );


  const result =
    serializer.serialize(snapshot);


  assert.equal(
    result.dependencyTraversal.issues.length,
    20
  );


  assert.ok(

    result.serializationLimitations.some(

      limitation =>

        limitation.category ===
          'dependencyTraversal'

    )

  );

});


test('Preserves unknown pull request reviewers', () => {

  const snapshot = createSnapshot();

  snapshot.context.developmentContext.pullRequests = [

    {

      id: 'pr-1',

      title: 'Payment retry implementation',

      reviewers: null

    }

  ];


  const result =
    serializer.serialize(snapshot);


  assert.equal(

    result.development.pullRequests[0].reviewers,

    null

  );

});


test('Preserves historical relationship semantics', () => {

  const snapshot = createSnapshot();

  snapshot.context.historicalKnowledge.candidates = [

    {

      key: 'CL-7',

      summary: 'Previous duplicate payment incident'

    }

  ];


  const result =
    serializer.serialize(snapshot);


  assert.equal(

    result.historicalKnowledge.candidates[0]
      .relationship,

    'POTENTIALLY_RELATED_HISTORICAL_ISSUE'

  );

});


test('Preserves source collection limitations in plain words', () => {

  const snapshot = createSnapshot();

  snapshot.warnings.push({

    source: 'confluence',

    code: 'PARTIAL_COLLECTION',

    message: 'Additional search results are available.'

  });


  const result =
    serializer.serialize(snapshot);


  assert.deepEqual(
    result.collectionWarnings,
    [{
      source: 'Confluence documentation',
      message: 'Additional search results are available.'
    }]
  );

});


test('Leaves placeholder sources out of source coverage', () => {

  // Code context comes from Jira's development panel, so the snapshot's
  // placeholder "bitbucket: not_integrated" must not be reported as a gap.

  const result =
    serializer.serialize(createSnapshot());

  assert.deepEqual(result.sourceCoverage, [
    { source: 'Jira issue details', status: 'Collected' }
  ]);

  assert.equal(result.sources, undefined);

  assert.doesNotMatch(
    JSON.stringify(result),
    /not_integrated|bitbucket"/i
  );

});


test('Explains why no services were identified', () => {

  const result =
    serializer.serialize(createSnapshot());

  assert.match(
    result.infrastructure.explanation,
    /no incidents linked/
  );

});


test('Does not expose graph and persistence metadata', () => {

  const snapshot = createSnapshot();

  snapshot.graph = {

    nodes: [],

    edges: []

  };


  snapshot.persistence = {

    snapshotId: 'internal-snapshot-id'

  };


  const result =
    serializer.serialize(snapshot);


  assert.equal(result.graph, undefined);

  assert.equal(result.persistence, undefined);

});


test('Reports accurate module availability without raw labels', () => {

  const result =
    serializer.serialize(createSnapshot());

  const capabilities = result.analyticalCapabilities;

  assert.match(capabilities.contextDiscovery, /Included/);

  // Without an M1 result, Blast Radius is offered through its action.
  assert.match(capabilities.blastRadius, /analyze-blast-radius/);

  assert.match(capabilities.incidentMemory, /analyze-incident-memory/);

  assert.match(capabilities.remediation, /analyze-remediation/);

  assert.match(capabilities.governance, /analyze-governance/);
  assert.match(capabilities.releaseConfidence, /assess-release-confidence/);

  assert.doesNotMatch(JSON.stringify(capabilities), /not_integrated/);

  assert.equal(result.blastRadius, undefined);

});


test('Does not send internal resource identifiers or raw discovery codes to Rovo', () => {

  const snapshot = createSnapshot();
  const serviceId = 'ari:cloud:graph::service/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';

  snapshot.context.jiraServiceManagement.services = [{
    id: serviceId,
    name: 'Checkout API',
    tier: 1,
    metadataStatus: 'collected',
    affectedIncidentKeys: ['CLOPS-7']
  }];
  snapshot.context.jiraServiceManagement.serviceDependencies = {
    status: 'partial',
    relationships: [{
      sourceServiceId: serviceId,
      targetServiceId: 'ari:cloud:graph::service/other',
      sourceName: 'Checkout API',
      targetName: 'Gateway',
      evidence: { workspaceId: 'ws-secret', attributeId: 'attr-1' }
    }]
  };
  snapshot.context.jiraServiceManagement.incidents = [{
    key: 'CLOPS-7',
    summary: 'Checkout outage',
    status: 'Resolved',
    affectedServiceIds: [serviceId],
    discovery: {
      relationship: 'EXPLICIT_INCIDENT_LINK',
      mentionedInDocuments: ['Checkout runbook'],
      matchedLabels: [],
      alreadyDiscovered: false
    }
  }];
  snapshot.context.developmentContext.pullRequests = [{
    id: 'ari:cloud:bitbucket::pr/1',
    displayId: '#1',
    title: 'Fix checkout timeout',
    linkedIssues: ['CL-1']
  }];
  snapshot.context.confluence.documents = [{
    id: '777',
    title: 'Checkout runbook',
    relationship: 'DOCUMENT_MENTIONS_ISSUE',
    content: 'Runbook text.'
  }];
  snapshot.warnings.push({
    source: 'jiraServiceManagement',
    code: 'SERVICE_METADATA_UNAVAILABLE',
    message: `Service ${serviceId}: HTTP 403`
  });

  const result = serializer.serialize(snapshot);
  const text = JSON.stringify(result);

  assert.ok(!text.includes('ari:cloud'));
  assert.ok(!text.includes('ws-secret'));
  assert.ok(!/EXPLICIT_INCIDENT_LINK|identifier-only/.test(text));
  assert.equal(result.infrastructure.services[0].name, 'Checkout API');
  assert.equal(result.infrastructure.services[0].id, undefined);
  assert.equal(result.infrastructure.services[0].metadataStatus, 'Service details collected');
  assert.equal(result.infrastructure.relationships[0].source, 'Checkout API');
  assert.equal(result.infrastructure.relationships[0].dependsOn, 'Gateway');
  assert.equal(result.operationalContext.incidents[0].discovery.relationship, 'Explicitly linked to the change');
  assert.deepEqual(result.operationalContext.incidents[0].discovery.mentionedInDocuments, ['Checkout runbook']);
  assert.equal(result.operationalContext.incidents[0].affectedServiceIds, undefined);
  assert.equal(result.development.pullRequests[0].id, undefined);
  assert.equal(result.documentation.documents[0].id, undefined);
  assert.match(result.collectionWarnings[0].message, /a linked resource/);
  assert.doesNotMatch(result.collectionWarnings[0].message, /HTTP 403/);
});


test('Embeds the Blast Radius headline when an M1 result is given', () => {

  const blastRadius = {
    module: 'M1',
    status: 'partial',
    summary: {
      impactSeverity: 'high',
      coverage: 'partial',
      blockers: { direct: { total: 1 }, transitive: { total: 0 } },
      dependents: { direct: { total: 2 }, transitive: { total: 1 } },
      services: { inferred: 1, potential: 0, critical: 1 },
      footprint: { pullRequests: 0, documents: 1 },
      stakeholders: 2
    },
    findings: [{
      id: 'm1:prerequisite:CL-2',
      category: 'direct-blocker',
      classification: 'explicit',
      severity: 'high',
      title: 'Direct blocker: CL-2 — Gateway upgrade',
      description: 'CL-1 is blocked by CL-2. CL-2 is unresolved (To Do).'
    }],
    limitations: [{ message: 'Service dependency data from Assets is incomplete.' }]
  };

  const result =
    serializer.serialize(createSnapshot(), { blastRadius });

  assert.equal(result.blastRadius.available, true);
  assert.equal(result.blastRadius.overallImpact, 'High');
  assert.equal(result.blastRadius.counts.workThatMustFinishFirst, 1);
  assert.equal(result.blastRadius.counts.workWaitingOnThisChange, 3);
  assert.equal(
    result.blastRadius.topFindings[0].area,
    'Work that must finish first (direct)'
  );
  assert.match(result.analyticalCapabilities.blastRadius, /Included/);

  // Internal category labels are translated, never sent raw.
  assert.doesNotMatch(JSON.stringify(result.blastRadius), /direct-blocker/);

});


test('Preserves the release decision boundary', () => {

  const result =
    serializer.serialize(createSnapshot());


  assert.equal(

    result.decisionBoundary,

    'Context discovery is not a release readiness assessment.'

  );

});


test('Produces a JSON-serializable response', () => {

  const result =
    serializer.serialize(createSnapshot());


  const serialized =
    JSON.stringify(result);


  const restored =
    JSON.parse(serialized);


  assert.equal(restored.module, 'M0');

  assert.equal(restored.issue.key, 'CL-1');

});


test('Does not mutate the original snapshot', () => {

  const snapshot = createSnapshot();

  const original =
    structuredClone(snapshot);


  serializer.serialize(snapshot);


  assert.deepEqual(snapshot, original);

});