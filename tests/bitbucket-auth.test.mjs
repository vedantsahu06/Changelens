import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BitbucketAuthService,
  BitbucketAuthError
} from '../src/modules/code-intelligence/services/bitbucket-auth.service.js';
import { BitbucketClient } from '../src/modules/code-intelligence/clients/bitbucket.client.js';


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

function provider(overrides = {}) {
  return {
    calls: [],
    ...overrides,
    async hasCredentials() {
      return overrides.connected !== false;
    }
  };
}


test('Requires trusted account and cloud identity before using Forge credentials', async () => {
  const service = new BitbucketAuthService({
    providerFactory: () => { throw new Error('must not run'); }
  });

  await assert.rejects(
    () => service.getConnectionStatus({ accountId: 'a' }),
    error => error instanceof BitbucketAuthError && error.code === 'AUTHENTICATION_REQUIRED'
  );
  await assert.rejects(
    () => service.getConnectionStatus({ cloudId: 'c' }),
    error => error instanceof BitbucketAuthError && error.code === 'AUTHENTICATION_REQUIRED'
  );
});


test('Status and authorization never return or store OAuth tokens', async () => {
  const storage = memoryStorage();
  const fakeProvider = provider({
    connected: true,
    async getAccount() {
      return { id: 'bb-account', displayName: 'Dana' };
    },
    async requestCredentials() {
      fakeProvider.calls.push('requestCredentials');
    }
  });

  const service = new BitbucketAuthService({
    storage,
    providerFactory: identity => {
      assert.equal(identity.accountId, IDENTITY.accountId);
      assert.equal(identity.cloudId, IDENTITY.cloudId);
      assert.equal(identity.installationId, null);
      return fakeProvider;
    }
  });

  const status = await service.getConnectionStatus(IDENTITY);
  assert.equal(status.connected, true);
  assert.deepEqual(status.account, { id: 'bb-account', displayName: 'Dana' });
  assert.equal(JSON.stringify(status).includes('token'), false);

  const authorized = await service.authorize(IDENTITY);
  assert.equal(authorized.connected, true);
  // Already authorized above: re-authorizing must not restart consent.
  assert.equal(fakeProvider.calls.includes('requestCredentials'), false);

  const storedText = JSON.stringify([...storage.data.entries()]);
  assert.doesNotMatch(storedText, /access_token|refresh_token|supersecret/);
});


test('Consent control exception from requestCredentials propagates to Forge', async () => {
  const needsAuthentication = Object.assign(
    new Error('Authentication Required'),
    {
      name: 'NEEDS_AUTHENTICATION_ERR',
      code: 'NEEDS_AUTHENTICATION_ERR',
      options: { isExpectedError: true }
    }
  );
  const service = new BitbucketAuthService({
    providerFactory: () => provider({
      connected: false,
      async requestCredentials() { throw needsAuthentication; }
    })
  });

  await assert.rejects(
    () => service.authorize(IDENTITY),
    error => error === needsAuthentication
  );
});


test('Reconnect clears the local suppression marker when Forge credentials still exist', async () => {
  const storage = memoryStorage();
  const fakeProvider = provider({
    connected: true,
    async getAccount() {
      return { id: 'bb-account', displayName: 'Dana' };
    },
    async requestCredentials() {
      throw new Error('requestCredentials must not run while connected');
    }
  });
  const service = new BitbucketAuthService({
    storage,
    providerFactory: () => fakeProvider
  });

  await service.disconnect(IDENTITY);
  assert.equal((await service.getConnectionStatus(IDENTITY)).reason, 'DISCONNECTED');

  const reconnected = await service.authorize(IDENTITY);
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.account.displayName, 'Dana');
  assert.equal(storage.data.size, 0);
});


test('Disconnect records a local suppression marker without tokens and blocks access', async () => {
  const storage = memoryStorage();
  let disconnected = false;
  const fakeProvider = provider({
    async disconnect() { disconnected = true; },
    async fetch(path) {
      return new Response(JSON.stringify({ path }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  const service = new BitbucketAuthService({
    storage,
    providerFactory: () => fakeProvider
  });

  const result = await service.disconnect(IDENTITY);
  assert.equal(result.disconnected, true);
  assert.equal(result.providerCredentialRemoved, true);
  assert.equal(result.localAccessDisabled, true);
  assert.equal(disconnected, true);

  const status = await service.getConnectionStatus(IDENTITY);
  assert.equal(status.connected, false);
  assert.equal(status.reason, 'DISCONNECTED');

  await assert.rejects(
    () => service.requireAuthorization(IDENTITY),
    error => error.code === 'AUTHORIZATION_REQUIRED'
  );

  const marker = [...storage.data.values()][0];
  assert.deepEqual(Object.keys(marker), ['disconnectedAt']);
});


test('Authorized transport is read-only and repository authorization fails closed', async () => {
  const transportCalls = [];
  const fakeProvider = provider({
    async fetch(path, init) {
      transportCalls.push({ path, init });
      return new Response('{}', { status: 200 });
    }
  });
  const service = new BitbucketAuthService({
    providerFactory: () => fakeProvider
  });

  const transport = await service.getAuthorizedTransport(IDENTITY);
  await transport('/2.0/repositories/pay/api', { method: 'GET' });
  assert.equal(transportCalls[0].init.method, 'GET');

  await assert.rejects(
    () => transport('/2.0/repositories/pay/api', { method: 'POST' }),
    error => error.code === 'READ_ONLY_VIOLATION'
  );

  await assert.rejects(
    () => service.requireAuthorization(IDENTITY, { workspace: 'pay' }, {
      checkRepository: async () => false
    }),
    error => error.code === 'REPOSITORY_ACCESS_DENIED'
  );

  const client = await service.getAuthorizedClient(IDENTITY);
  assert.ok(client instanceof BitbucketClient);
});


test('Missing credentials and provider failures degrade to safe status codes', async () => {
  const service = new BitbucketAuthService({
    providerFactory: () => provider({ connected: false })
  });
  const status = await service.getConnectionStatus(IDENTITY);
  assert.equal(status.connected, false);
  assert.equal(status.reason, 'AUTHORIZATION_REQUIRED');

  const broken = new BitbucketAuthService({
    providerFactory: () => { throw new Error('provider token leaked?'); }
  });
  const brokenStatus = await broken.getConnectionStatus(IDENTITY);
  assert.equal(brokenStatus.connected, false);
  assert.equal(brokenStatus.reason, 'AUTHORIZATION_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(brokenStatus), /provider token leaked/);
});
