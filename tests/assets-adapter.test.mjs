/**
 * Assets schema mapping and discovery tests.
 *
 * These tests exercise the real AssetsAdapter and ServiceDependencyService
 * through the scripted Forge request stub. They verify that site-specific
 * schema/attribute names are configurable, that discovery only uses schemas
 * returned by Assets, and that missing/ambiguous/denied/malformed responses
 * produce explicit safe diagnostics instead of silent empty results.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { installForge, jsonResponse } from './helpers/forge-test-kit.mjs';

const { AssetsAdapter } = await import(
  '../src/modules/context-discovery/adapters/assets.adapter.js'
);
const { ServiceDependencyService } = await import(
  '../src/modules/context-discovery/services/service-dependency.service.js'
);
const { ASSETS_ENV_KEYS } = await import(
  '../src/modules/context-discovery/config/assets.config.js'
);

const SERVICE_A = 'ari:cloud:graph::service/service-a';
const SERVICE_B = 'ari:cloud:graph::service/service-b';
const SERVICE_C = 'ari:cloud:graph::service/service-c';
const KNOWN_SERVICES = [{ id: SERVICE_A }, { id: SERVICE_B }];

const WORKSPACE_URL = '/rest/servicedeskapi/assets/workspace';
const SCHEMA_LIST_PATTERN = /^\/jsm\/assets\/workspace\/[^/]+\/v1\/objectschema\/list/;
const AQL_PATTERN = /^\/jsm\/assets\/workspace\/[^/]+\/v1\/object\/aql/;

const CLEAN_ENV = {};


function emptyData() {
  return { values: [], objectTypeAttributes: [] };
}


function registryData({
  serviceAttribute = 'a_service_id',
  dependencyReference = 'a_depends_on',
  workspaceId = 'ws1',
  sourceService = SERVICE_A,
  targetService = SERVICE_B,
  includeDependency = true
} = {}) {
  const sourceAttributes = [
    {
      objectTypeAttributeId: '10',
      objectAttributeValues: [{ value: sourceService }]
    }
  ];

  if (includeDependency) {
    // In Assets, a reference attribute lives on the source object and its
    // value points at the target object.
    sourceAttributes.push({
      objectTypeAttributeId: '20',
      objectAttributeValues: [
        {
          referencedObject: {
            globalId: `${workspaceId}:2`,
            id: '2'
          }
        }
      ]
    });
  }

  return {
    objectTypeAttributes: [
      { id: '10', name: serviceAttribute },
      {
        id: '20',
        name: 'Dependencies',
        referenceType: { id: '99', name: dependencyReference }
      }
    ],
    values: [
      {
        id: '1',
        globalId: `${workspaceId}:1`,
        objectKey: 'SR-1',
        label: 'Service One',
        attributes: sourceAttributes
      },
      {
        id: '2',
        globalId: `${workspaceId}:2`,
        objectKey: 'SR-2',
        label: 'Service Two',
        attributes: [
          {
            objectTypeAttributeId: '10',
            objectAttributeValues: [{ value: targetService }]
          }
        ]
      }
    ],
    isLast: true
  };
}


function queryText(request) {
  return JSON.parse(request.options.body).qlQuery;
}


function queryCalls(requests) {
  return requests
    .filter(request => AQL_PATTERN.test(request.path))
    .map(queryText);
}


function schemaListCalls(requests) {
  return requests.filter(request => SCHEMA_LIST_PATTERN.test(request.path));
}


test('Default mapping preserves existing configured schema/attribute behaviour', async () => {
  const queries = [];

  const requests = installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, request => {
      queries.push(queryText(request));
      return jsonResponse(registryData());
    }]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'collected', JSON.stringify(result.warnings));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.relationships.length, 1);

  const relationship = result.relationships[0];
  assert.equal(relationship.sourceServiceId, SERVICE_A);
  assert.equal(relationship.targetServiceId, SERVICE_B);
  assert.equal(relationship.evidence.attributeName, 'Dependencies');
  assert.equal(relationship.evidence.referenceType, 'a_depends_on');

  assert.equal(result.statistics.registryObjects, 2);
  assert.equal(result.statistics.mappedObjects, 2);
  assert.equal(result.statistics.matchedServices, 2);
  assert.equal(result.statistics.unmatchedServices, 0);
  assert.equal(result.statistics.dependencies, 1);

  assert.deepEqual(queries, ['objectSchema = "a_software_registry"']);
  assert.equal(requests.length, 2, 'configured mapping must not call schema discovery');
  assert.equal(schemaListCalls(requests).length, 0);
});


test('Configured schema, service attribute and reference type names are honoured', async () => {
  const queries = [];

  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, request => {
      queries.push(queryText(request));
      return jsonResponse(registryData({
        serviceAttribute: 'Service ID',
        dependencyReference: 'Depends on'
      }));
    }]
  ]);

  const adapter = new AssetsAdapter({
    env: CLEAN_ENV,
    mapping: {
      schemaNames: ['Services Registry'],
      serviceIdAttributeNames: ['Service ID'],
      dependencyReferenceTypeNames: ['Depends on']
    }
  });

  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'collected', JSON.stringify(result.warnings));
  assert.equal(result.relationships.length, 1);
  assert.equal(result.relationships[0].evidence.referenceType, 'Depends on');
  assert.deepEqual(queries, ['objectSchema = "Services Registry"']);
});


test('Environment-provided mapping configures discovery and attribute names', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, request => {
      assert.equal(queryText(request), 'objectSchema = "Env Registry"');
      return jsonResponse(registryData({
        serviceAttribute: 'Svc Id',
        dependencyReference: 'Uses'
      }));
    }]
  ]);

  const env = {
    [ASSETS_ENV_KEYS.schemaNames]: 'Env Registry',
    [ASSETS_ENV_KEYS.serviceIdAttributes]: 'Svc Id',
    [ASSETS_ENV_KEYS.dependencyReferenceTypes]: 'Uses'
  };

  const adapter = new AssetsAdapter({ env });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'collected', JSON.stringify(result.warnings));
  assert.equal(result.relationships.length, 1);
  assert.equal(result.relationships[0].evidence.referenceType, 'Uses');
});


test('Empty configured schema uses the live schema list to discover a matching schema', async () => {
  const queries = [];

  const requests = installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '1', name: 'HR', objectSchemaKey: 'HR', objectCount: 10 },
        { id: '27', name: 'Software Registry', objectSchemaKey: 'SR', objectCount: 2 }
      ],
      isLast: true
    })],
    [AQL_PATTERN, request => {
      const query = queryText(request);
      queries.push(query);

      if (query === 'objectSchema = "Software Registry"') {
        return jsonResponse(registryData());
      }

      return jsonResponse(emptyData());
    }]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const results = await adapter.discoverSoftwareRegistry();

  assert.equal(results.length, 1);
  assert.equal(results[0].schema.source, 'discovered');
  assert.equal(results[0].schema.schemaName, 'Software Registry');
  assert.deepEqual(results[0].diagnostics, []);

  // Reuse the adapter result rather than running discovery a second time so
  // the request assertions below cover exactly one discovery flow.
  const service = new ServiceDependencyService({
    env: CLEAN_ENV,
    assetsAdapter: {
      mapping: adapter.mapping,
      discoverSoftwareRegistry: async () => results
    }
  });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'collected', JSON.stringify(result.warnings));
  assert.equal(result.relationships.length, 1);
  assert.equal(schemaListCalls(requests).length, 1);
  assert.deepEqual(queries, [
    'objectSchema = "a_software_registry"',
    'objectSchema = "Software Registry"'
  ]);
  assert.ok(!queries.some(query => query.includes('"HR"')), 'unrelated schemas are never queried');
});


test('A configured schema key resolves through the schema list to its actual name', async () => {
  const queries = [];

  const requests = installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '27', name: 'Software Registry', objectSchemaKey: 'SR', objectCount: 2 }
      ]
    })],
    [AQL_PATTERN, request => {
      const query = queryText(request);
      queries.push(query);

      if (query === 'objectSchema = "SR"') {
        return jsonResponse({ message: 'unsupported schema alias' }, 400);
      }

      if (query === 'objectSchema = "Software Registry"') {
        return jsonResponse(registryData());
      }

      return jsonResponse(emptyData());
    }]
  ]);

  const adapter = new AssetsAdapter({
    env: CLEAN_ENV,
    mapping: { schemaNames: ['SR'] }
  });

  const results = await adapter.discoverSoftwareRegistry();

  assert.equal(results[0].schema.source, 'configured-schema-list');
  assert.equal(results[0].schema.schemaName, 'Software Registry');
  assert.deepEqual(results[0].diagnostics, []);
  assert.equal(schemaListCalls(requests).length, 1);
  assert.deepEqual(queries, [
    'objectSchema = "SR"',
    'objectSchema = "Software Registry"'
  ]);
});


test('A listed schema whose configured alias returns no rows falls back to its ID', async () => {
  const queries = [];

  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '27', name: 'Services', objectSchemaKey: 'Services', objectCount: 2 }
      ]
    })],
    [AQL_PATTERN, request => {
      const query = queryText(request);
      queries.push(query);

      if (query === 'objectSchema = "27"') {
        return jsonResponse(registryData());
      }

      return jsonResponse(emptyData());
    }]
  ]);

  const adapter = new AssetsAdapter({
    env: CLEAN_ENV,
    mapping: { schemaNames: ['Services'] }
  });

  const results = await adapter.discoverSoftwareRegistry();

  assert.equal(results[0].data.values.length, 2);
  assert.equal(results[0].schema.source, 'configured-schema-list');
  assert.equal(results[0].schema.schemaId, '27');
  assert.deepEqual(queries, [
    'objectSchema = "Services"',
    'objectSchema = "27"'
  ]);
});


test('Missing schema reports available schemas without guessing a schema whose name lacks both terms', async () => {
  const queries = [];

  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '1', name: 'HR', objectSchemaKey: 'HR', objectCount: 10 },
        { id: '2', name: 'Software', objectSchemaKey: 'SW', objectCount: 4 }
      ]
    })],
    [AQL_PATTERN, request => {
      queries.push(queryText(request));
      return jsonResponse(emptyData());
    }]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.registryObjects, 0);
  assert.equal(result.statistics.dependencies, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('Configured Assets schema selector(s) returned no objects') &&
      warning.includes('Available schemas: HR, Software') &&
      warning.includes('CHANGELENS_ASSETS_SCHEMA_NAMES')
    ),
    JSON.stringify(result.warnings)
  );
  assert.deepEqual(queries, ['objectSchema = "a_software_registry"']);
});


test('Multiple matching discovered schemas are reported and only one is used', async () => {
  const queries = [];

  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '27', name: 'Software Registry Core', objectSchemaKey: 'SRC', objectCount: 2 },
        { id: '28', name: 'Software Registry Edge', objectSchemaKey: 'SRE', objectCount: 2 }
      ]
    })],
    [AQL_PATTERN, request => {
      const query = queryText(request);
      queries.push(query);

      if (query === 'objectSchema = "Software Registry Core"') {
        return jsonResponse(registryData({
          workspaceId: 'ws1',
          sourceService: SERVICE_A,
          targetService: SERVICE_B
        }));
      }

      if (query === 'objectSchema = "Software Registry Edge"') {
        return jsonResponse(registryData({
          workspaceId: 'ws1',
          sourceService: SERVICE_B,
          targetService: SERVICE_C
        }));
      }

      return jsonResponse(emptyData());
    }]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'partial');
  assert.equal(result.relationships.length, 1, 'objects from both schemas are not merged');
  assert.equal(result.relationships[0].sourceServiceId, SERVICE_A);
  assert.equal(result.relationships[0].targetServiceId, SERVICE_B);

  assert.ok(
    result.warnings.some(warning =>
      warning.includes('Multiple Assets schemas matched the discovery terms') &&
      warning.includes('Software Registry Core') &&
      warning.includes('Software Registry Edge') &&
      warning.includes('CHANGELENS_ASSETS_SCHEMA_NAMES')
    ),
    JSON.stringify(result.warnings)
  );

  assert.deepEqual(queries, [
    'objectSchema = "a_software_registry"',
    'objectSchema = "Software Registry Core"',
    'objectSchema = "Software Registry Edge"'
  ]);
});


test('Denied schema discovery degrades to an explicit diagnostic without raw response text', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      message: 'SENSITIVE_UPSTREAM_BODY'
    }, 403)],
    [AQL_PATTERN, () => jsonResponse(emptyData())]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.equal(result.relationships.length, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('Assets schema discovery failed: access denied (HTTP 403)') &&
      warning.includes('CHANGELENS_ASSETS_SCHEMA_NAMES')
    ),
    JSON.stringify(result.warnings)
  );
  assert.ok(
    !JSON.stringify(result).includes('SENSITIVE_UPSTREAM_BODY'),
    'raw upstream error bodies must not leak into diagnostics'
  );
});


test('Denied object query stops without calling schema discovery', async () => {
  const requests = installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({ values: [] })],
    [AQL_PATTERN, () => jsonResponse({ message: 'FORBIDDEN_SECRET' }, 403)]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.equal(schemaListCalls(requests).length, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('Assets query failed: access denied (HTTP 403)') &&
      warning.includes('CHANGELENS_ASSETS_SCHEMA_NAMES')
    ),
    JSON.stringify(result.warnings)
  );
  assert.ok(!JSON.stringify(result).includes('FORBIDDEN_SECRET'));
});


test('A configured schema that exists but has no objects is not reported as a mapping mismatch', async () => {
  const requests = installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({
      values: [
        { id: '1', name: 'a_software_registry', objectSchemaKey: 'a_software_registry', objectCount: 0 }
      ]
    })],
    [AQL_PATTERN, () => jsonResponse(emptyData())]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const results = await adapter.discoverSoftwareRegistry();

  assert.equal(results.length, 1);
  assert.deepEqual(results[0].diagnostics, []);
  assert.equal(schemaListCalls(requests).length, 1);

  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.mappedObjects, 0);
  assert.ok(
    !result.warnings.some(warning =>
      warning.includes('No Assets object schema matched') ||
      warning.includes('Configured Assets schema selector(s) returned no objects')
    ),
    JSON.stringify(result.warnings)
  );
});


test('Attribute mismatch diagnostics name the expected and available attributes', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, () => jsonResponse(registryData({
      serviceAttribute: 'Service ID'
    }))]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.mappedObjects, 0);
  assert.equal(result.relationships.length, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('No Assets attribute matched the configured service ID attribute name(s)') &&
      warning.includes('(a_service_id)') &&
      warning.includes('"Service ID"') &&
      warning.includes('CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES')
    ),
    JSON.stringify(result.warnings)
  );
});


test('Near-miss attribute names are not false-matched', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, () => jsonResponse(registryData({
      serviceAttribute: 'a_service_id_extra'
    }))]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.mappedObjects, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('No Assets attribute matched the configured service ID attribute name(s)')
    ),
    JSON.stringify(result.warnings)
  );
});


test('Dependency reference type mismatch is diagnosed without inventing relationships', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [AQL_PATTERN, () => jsonResponse(registryData({
      dependencyReference: 'Depends on'
    }))]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.mappedObjects, 2);
  assert.equal(result.relationships.length, 0);
  assert.equal(result.statistics.dependencies, 0);
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('No Assets reference attribute matched the configured dependency reference type name(s)') &&
      warning.includes('(a_depends_on)') &&
      warning.includes('"Depends on"') &&
      warning.includes('CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES')
    ),
    JSON.stringify(result.warnings)
  );
});


test('One failed workspace does not discard another workspace with usable objects', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({
      values: [{ workspaceId: 'ws-denied' }, { workspaceId: 'ws-ok' }]
    })],
    [AQL_PATTERN, request => {
      if (request.path.includes('/ws-denied/')) {
        return jsonResponse({}, 403);
      }

      return jsonResponse(registryData({ workspaceId: 'ws-ok' }));
    }]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });
  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover(KNOWN_SERVICES);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.registryObjects, 2);
  assert.equal(result.statistics.mappedObjects, 2);
  assert.equal(result.relationships.length, 1);
  assert.ok(
    result.warnings.some(warning => warning.includes('access denied (HTTP 403)')),
    JSON.stringify(result.warnings)
  );
});


test('Malformed workspace and query responses fail safely with explicit diagnostics', async () => {
  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: 'not-an-array' })]
  ]);

  const adapter = new AssetsAdapter({ env: CLEAN_ENV });

  await assert.rejects(
    adapter.discoverSoftwareRegistry(),
    error =>
      error.code === 'ASSETS_MALFORMED_RESPONSE' &&
      error.message.includes('malformed')
  );

  installForge([
    [WORKSPACE_URL, () => jsonResponse({ values: [{ workspaceId: 'ws1' }] })],
    [SCHEMA_LIST_PATTERN, () => jsonResponse({ values: [] })],
    [AQL_PATTERN, () => ({
      ok: true,
      status: 200,
      json: async () => null,
      text: async () => ''
    })]
  ]);

  const service = new ServiceDependencyService({ assetsAdapter: adapter, env: CLEAN_ENV });
  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.ok(
    result.warnings.some(warning =>
      warning.includes('Assets object query returned a malformed response')
    ),
    JSON.stringify(result.warnings)
  );
});


test('Malformed adapter data is reported instead of throwing', async () => {
  const service = new ServiceDependencyService({
    env: CLEAN_ENV,
    assetsAdapter: {
      discoverSoftwareRegistry: async () => [
        { workspaceId: 'ws1', data: { values: 'bad', objectTypeAttributes: {} } },
        null
      ]
    }
  });

  const result = await service.discover([{ id: SERVICE_A }]);

  assert.equal(result.status, 'partial');
  assert.equal(result.statistics.registryObjects, 0);
  assert.ok(
    result.warnings.some(warning => warning.includes('were malformed')),
    JSON.stringify(result.warnings)
  );
  assert.ok(
    result.warnings.some(warning => warning.includes('malformed result entry')),
    JSON.stringify(result.warnings)
  );
});
