import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bitbucketAuthService,
  checkBitbucketCodeAccess
} from '../src/modules/code-intelligence/runtime.js';


const IDENTITY = { accountId: 'account-1', cloudId: 'cloud-1' };

function memoryStorage() {
  const data = new Map();
  return {
    data,
    async get(key) { return data.get(key) ?? null; },
    async set(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); }
  };
}


test('Rovo access check falls back to a recent panel snapshot when provider hasCredentials is false', async () => {
  const originalProviderFactory = bitbucketAuthService.providerFactory;
  const originalStorage = bitbucketAuthService.storage;

  try {
    bitbucketAuthService.providerFactory = () => ({
      async hasCredentials() { return false; },
      async getAccount() { return undefined; }
    });
    bitbucketAuthService.storage = memoryStorage();

    const deniedWithoutFallback = await checkBitbucketCodeAccess(IDENTITY, {});
    assert.equal(deniedWithoutFallback.allowed, false);
    assert.equal(deniedWithoutFallback.reasonCode, 'AUTHORIZATION_REQUIRED');

    const allowed = await checkBitbucketCodeAccess(IDENTITY, {
      allowRecentPanelSnapshot: true
    });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.basis, 'recent-panel-snapshot');

    // Explicit disconnect still fails closed even with fallback allowed.
    await bitbucketAuthService.rememberDisconnected(IDENTITY);
    const disconnected = await checkBitbucketCodeAccess(IDENTITY, {
      allowRecentPanelSnapshot: true
    });
    assert.equal(disconnected.allowed, false);
    assert.equal(disconnected.reasonCode, 'DISCONNECTED');
  } finally {
    bitbucketAuthService.providerFactory = originalProviderFactory;
    bitbucketAuthService.storage = originalStorage;
  }
});


test('Rovo access check still requires complete trusted identity', async () => {
  const result = await checkBitbucketCodeAccess(
    { accountId: 'account-1', cloudId: '' },
    { allowRecentPanelSnapshot: true }
  );
  assert.equal(result.allowed, false);
  assert.equal(result.reasonCode, 'AUTHORIZATION_REQUIRED');
});
