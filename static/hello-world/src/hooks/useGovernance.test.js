import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';
import { useGovernance } from './useGovernance';

jest.mock('@forge/bridge', () => ({
  invoke: jest.fn()
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let latest;

function Harness({ onChanged }) {
  latest = useGovernance({ onChanged });
  return null;
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue({
    success: true,
    evaluated: false,
    obligations: [],
    permissions: {}
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

test('governance evaluation and mutations refresh dependent analysis', async () => {
  const onChanged = jest.fn();
  await act(async () => {
    root.render(<Harness onChanged={onChanged} />);
  });
  await act(async () => {});

  invoke.mockResolvedValueOnce({ success: true, evaluated: true, obligations: [], permissions: {} });
  await act(async () => {
    await latest.evaluate('snap-1');
  });
  expect(onChanged).toHaveBeenCalledTimes(1);

  invoke.mockResolvedValueOnce({ success: true, obligations: [], permissions: {} });
  await act(async () => {
    await latest.runAction('updateGovernanceStatus', { status: 'IN_PROGRESS' });
  });
  expect(onChanged).toHaveBeenCalledTimes(2);
});

test('failed governance actions do not refresh dependent analysis', async () => {
  const onChanged = jest.fn();
  await act(async () => {
    root.render(<Harness onChanged={onChanged} />);
  });
  await act(async () => {});

  invoke.mockResolvedValueOnce({ success: false, error: { message: 'Conflict' } });
  await act(async () => {
    await latest.runAction('updateGovernanceStatus', { status: 'IN_PROGRESS' });
  });
  expect(onChanged).not.toHaveBeenCalled();
});
