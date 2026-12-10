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


test('Preserves source collection limitations', () => {

  const snapshot = createSnapshot();

  snapshot.warnings.push({

    source: 'bitbucket',

    code: 'SOURCE_UNAVAILABLE',

    message: 'Direct Bitbucket integration unavailable'

  });


  const result =
    serializer.serialize(snapshot);


  assert.deepEqual(
    result.collectionWarnings,
    snapshot.warnings
  );


  assert.equal(
    result.sources.bitbucket.status,
    'not_integrated'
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


test('Does not claim unavailable module capabilities', () => {

  const result =
    serializer.serialize(createSnapshot());


  assert.equal(

    result.analyticalCapabilities.contextDiscovery,

    'available'

  );


  const unavailableModules = [

    'blastRadius',

    'incidentMemory',

    'governance',

    'remediation',

    'releaseConfidence'

  ];


  for (const module of unavailableModules) {

    assert.equal(

      result.analyticalCapabilities[module],

      'not_integrated'

    );

  }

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