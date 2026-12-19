import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ASSETS_ENV_KEYS,
  resolveAssetsMapping,
  buildSchemaAql,
  quoteAqlString,
  configuredSchemaSelectors,
  matchesConfiguredNames
} from '../src/modules/context-discovery/config/assets.config.js';


test('Assets mapping defaults preserve the documented legacy defaults', () => {
  const mapping = resolveAssetsMapping({}, { env: {} });

  assert.deepEqual([...mapping.schemaNames], ['a_software_registry']);
  assert.deepEqual([...mapping.schemaIds], []);
  assert.deepEqual([...mapping.serviceIdAttributeNames], ['a_service_id']);
  assert.deepEqual([...mapping.dependencyReferenceTypeNames], ['a_depends_on']);
  assert.equal(mapping.discovery.enabled, true);
  assert.deepEqual([...mapping.discovery.nameTerms], ['software', 'registry']);
  assert.equal(mapping.discovery.maxCandidates, 3);
});


test('Assets mapping reads environment lists and booleans safely', () => {
  const mapping = resolveAssetsMapping({}, {
    env: {
      [ASSETS_ENV_KEYS.schemaNames]: ' Services Registry ,Service Registry, services registry ',
      [ASSETS_ENV_KEYS.serviceIdAttributes]: 'Service ID, ServiceIdentifier',
      [ASSETS_ENV_KEYS.dependencyReferenceTypes]: 'Depends on, Uses',
      [ASSETS_ENV_KEYS.schemaDiscovery]: 'false',
      [ASSETS_ENV_KEYS.schemaDiscoveryTerms]: 'service, registry'
    }
  });

  assert.deepEqual([...mapping.schemaNames], ['Services Registry', 'Service Registry']);
  assert.deepEqual([...mapping.schemaIds], []);
  assert.deepEqual([...mapping.serviceIdAttributeNames], ['Service ID', 'ServiceIdentifier']);
  assert.deepEqual([...mapping.dependencyReferenceTypeNames], ['Depends on', 'Uses']);
  assert.equal(mapping.discovery.enabled, false);
  assert.deepEqual([...mapping.discovery.nameTerms], ['service', 'registry']);
});


test('Setting only schema IDs clears the default schema name selector', () => {
  const mapping = resolveAssetsMapping({}, {
    env: {
      [ASSETS_ENV_KEYS.schemaIds]: '27, 28'
    }
  });

  assert.deepEqual([...mapping.schemaNames], []);
  assert.deepEqual([...mapping.schemaIds], ['27', '28']);
  assert.deepEqual(
    configuredSchemaSelectors(mapping).map(selector => `${selector.kind}:${selector.value}`),
    ['id:27', 'id:28']
  );
});


test('Explicit constructor options win over environment values', () => {
  const mapping = resolveAssetsMapping(
    {
      schemaIds: ['99'],
      serviceIdAttributeNames: ['Custom Service ID'],
      dependencyReferenceTypeNames: ['Custom Depends'],
      discovery: { enabled: false, nameTerms: ['service'], maxCandidates: 1 }
    },
    {
      env: {
        [ASSETS_ENV_KEYS.schemaNames]: 'Environment Schema',
        [ASSETS_ENV_KEYS.serviceIdAttributes]: 'Environment Attribute'
      }
    }
  );

  assert.deepEqual([...mapping.schemaNames], []);
  assert.deepEqual([...mapping.schemaIds], ['99']);
  assert.deepEqual([...mapping.serviceIdAttributeNames], ['Custom Service ID']);
  assert.deepEqual([...mapping.dependencyReferenceTypeNames], ['Custom Depends']);
  assert.equal(mapping.discovery.enabled, false);
  assert.deepEqual([...mapping.discovery.nameTerms], ['service']);
  assert.equal(mapping.discovery.maxCandidates, 1);
});


test('AQL string escaping and configured name matching are exact and safe', () => {
  assert.equal(quoteAqlString('A "B" \\ C'), '"A \\"B\\" \\\\ C"');
  assert.equal(
    buildSchemaAql('A "B" \\ C'),
    'objectSchema = "A \\"B\\" \\\\ C"'
  );

  assert.equal(matchesConfiguredNames(' a_service_id ', ['a_service_id']), true);
  assert.equal(matchesConfiguredNames('A_SERVICE_ID', ['a_service_id']), true);
  assert.equal(matchesConfiguredNames('a_service_id_extra', ['a_service_id']), false);
  assert.equal(matchesConfiguredNames('Service ID', ['a_service_id']), false);
  assert.equal(matchesConfiguredNames(undefined, ['a_service_id']), false);
});
