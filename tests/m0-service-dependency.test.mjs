import test from 'node:test';
import assert from 'node:assert/strict';

import { ServiceDependencyService } from '../src/modules/context-discovery/services/service-dependency.service.js';

test('no Assets calls are made when no services were discovered', async () => {
  let calls = 0;

  const service = new ServiceDependencyService({
    assetsAdapter: {
      discoverSoftwareRegistry: async () => {
        calls += 1;
        return [];
      }
    }
  });

  const result = await service.discover([]);

  assert.equal(calls, 0);
  assert.equal(result.status, 'not-collected');
  assert.deepEqual(result.relationships, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.statistics.dependencies, 0);
});

test('known services still trigger Assets dependency discovery', async () => {
  let calls = 0;

  const service = new ServiceDependencyService({
    assetsAdapter: {
      discoverSoftwareRegistry: async () => {
        calls += 1;
        return [];
      }
    }
  });

  const result = await service.discover([{ id: 'ari:cloud:graph::service/x' }]);

  assert.equal(calls, 1);
  assert.equal(result.status, 'partial');
  assert.ok(result.warnings.includes('No accessible Assets workspaces'));
});
