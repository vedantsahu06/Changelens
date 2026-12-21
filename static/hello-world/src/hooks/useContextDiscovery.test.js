import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';
import { useContextDiscovery } from './useContextDiscovery';

jest.mock('@forge/bridge', () => ({
  invoke: jest.fn()
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let latest;

function Harness() {
  latest = useContextDiscovery();
  return null;
}

const cachedSnapshot = {
  context: { jira: { issue: { key: 'PLAT-33571' } } },
  persistence: { status: 'persisted', snapshotId: 'snap-cached' }
};

const freshSnapshot = {
  context: { jira: { issue: { key: 'PLAT-33571' } } },
  persistence: { status: 'persisted', snapshotId: 'snap-fresh' }
};

beforeEach(() => {
  invoke.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(<Harness />);
  });
}

test('initial panel load uses a fresh persisted snapshot without full discovery', async () => {
  invoke.mockImplementation(async resolver => {
    if (resolver === 'getLatestContext') return cachedSnapshot;
    if (resolver === 'discoverContext') return freshSnapshot;
    throw new Error(`unexpected resolver ${resolver}`);
  });

  await render();
  let result;
  await act(async () => {
    result = await latest.discoverContext({ preferCache: true });
  });

  expect(result.persistence.snapshotId).toBe('snap-cached');
  expect(latest.snapshot.persistence.snapshotId).toBe('snap-cached');
  expect(invoke.mock.calls.map(call => call[0])).toEqual(['getLatestContext']);
});

test('falls back to discovery when no recent snapshot is available', async () => {
  invoke.mockImplementation(async resolver => {
    if (resolver === 'getLatestContext') return { success: true, available: false };
    if (resolver === 'discoverContext') return freshSnapshot;
    throw new Error(`unexpected resolver ${resolver}`);
  });

  await render();
  let result;
  await act(async () => {
    result = await latest.discoverContext({ preferCache: true });
  });

  expect(result.persistence.snapshotId).toBe('snap-fresh');
  expect(invoke.mock.calls.map(call => call[0])).toEqual([
    'getLatestContext',
    'discoverContext'
  ]);
});

test('explicit refresh bypasses the cache and always rediscovers', async () => {
  invoke.mockResolvedValue(freshSnapshot);

  await render();
  await act(async () => {
    await latest.discoverContext();
  });

  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('discoverContext');
});
