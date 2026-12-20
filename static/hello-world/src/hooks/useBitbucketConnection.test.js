import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { useBitbucketConnection } from './useBitbucketConnection';

const mockBridge = {
  getBitbucketConnection: jest.fn(),
  authorizeBitbucket: jest.fn(),
  disconnectBitbucket: jest.fn(),
  getRepositoryAssociations: jest.fn(),
  saveRepositoryAssociation: jest.fn(),
  removeRepositoryAssociation: jest.fn()
};

jest.mock('../services/bitbucket.service', () => ({
  getBitbucketConnection: (...args) => mockBridge.getBitbucketConnection(...args),
  authorizeBitbucket: (...args) => mockBridge.authorizeBitbucket(...args),
  disconnectBitbucket: (...args) => mockBridge.disconnectBitbucket(...args),
  getRepositoryAssociations: (...args) => mockBridge.getRepositoryAssociations(...args),
  saveRepositoryAssociation: (...args) => mockBridge.saveRepositoryAssociation(...args),
  removeRepositoryAssociation: (...args) => mockBridge.removeRepositoryAssociation(...args)
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let latest;

function Harness() {
  latest = useBitbucketConnection();
  return null;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  Object.values(mockBridge).forEach(mock => mock.mockReset());
  mockBridge.getBitbucketConnection.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: false,
    reason: 'AUTHORIZATION_REQUIRED'
  });
  mockBridge.getRepositoryAssociations.mockResolvedValue([]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(<Harness />);
  });
  await act(async () => {});
}

test('loads connection state and associates only issue-scoped repositories', async () => {
  mockBridge.getRepositoryAssociations.mockResolvedValue([
    { workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }
  ]);

  await render();

  expect(latest.loading).toBe(false);
  expect(latest.connected).toBe(false);
  expect(latest.associations).toHaveLength(1);
  expect(mockBridge.getBitbucketConnection).toHaveBeenCalledTimes(1);
});

test('connect, save and disconnect refresh the connection state', async () => {
  await render();

  mockBridge.authorizeBitbucket.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: true,
    account: { displayName: 'Dana' }
  });
  mockBridge.getBitbucketConnection.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: true,
    account: { displayName: 'Dana' }
  });

  await act(async () => {
    await latest.connect();
  });
  expect(latest.connected).toBe(true);

  mockBridge.saveRepositoryAssociation.mockResolvedValue({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  });
  await act(async () => {
    await latest.addAssociation({ workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' });
  });
  expect(mockBridge.saveRepositoryAssociation).toHaveBeenCalledWith({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  });

  mockBridge.disconnectBitbucket.mockResolvedValue({ success: true, disconnected: true });
  mockBridge.getBitbucketConnection.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: false,
    reason: 'DISCONNECTED'
  });
  await act(async () => {
    await latest.disconnect();
  });
  expect(latest.connected).toBe(false);
});

test('bridge failures become safe UI errors without raw details', async () => {
  mockBridge.getBitbucketConnection.mockRejectedValue(new Error('secret backend detail'));
  await render();

  expect(latest.error).toBe('Unable to load Bitbucket connection status.');
  expect(latest.error).not.toMatch(/secret/);
});


test('expected authorization interruption clears the error and reloads real provider status', async () => {
  await render();
  const initialCalls = mockBridge.getBitbucketConnection.mock.calls.length;

  mockBridge.authorizeBitbucket.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: false,
    pendingAuthorization: true,
    reason: 'AUTHORIZATION_PENDING'
  });
  mockBridge.getBitbucketConnection.mockResolvedValue({
    success: true,
    provider: 'bitbucket',
    connected: false,
    reason: 'AUTHORIZATION_REQUIRED'
  });

  let result;
  await act(async () => {
    result = await latest.connect();
  });

  expect(result.pendingAuthorization).toBe(true);
  expect(latest.error).toBeNull();
  expect(mockBridge.getBitbucketConnection.mock.calls.length).toBeGreaterThan(initialCalls);
});


test('genuine authorization failure still shows the safe connect error', async () => {
  await render();

  mockBridge.authorizeBitbucket.mockRejectedValue(new Error('secret oauth failure'));
  let result;
  await act(async () => {
    result = await latest.connect();
  });

  expect(result).toBeNull();
  expect(latest.error).toBe('Unable to start Bitbucket authorization.');
  expect(latest.error).not.toMatch(/secret/);
});
