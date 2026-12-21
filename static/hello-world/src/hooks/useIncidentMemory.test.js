// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';

import { useIncidentMemory } from './useIncidentMemory';


jest.mock('@forge/bridge', () => ({
  invoke: jest.fn()
}));


globalThis.IS_REACT_ACT_ENVIRONMENT = true;


function Probe({ snapshotId }) {
  const state = useIncidentMemory(snapshotId);
  return (
    <div data-testid="state">
      {`${state.status}:${state.result?.marker || ''}`}
    </div>
  );
}


let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  invoke.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(element) {
  await act(async () => { root.render(element); });
  await act(async () => {});
}


test('an older in-flight response cannot overwrite a cached snapshot switch', async () => {
  const pending = [];
  invoke.mockImplementation(() => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
  }));

  await render(<Probe snapshotId="snap-b" />);
  expect(pending.length).toBe(1);

  await act(async () => {
    pending[0].resolve({ success: true, result: { module: 'M2', marker: 'B' } });
  });
  await act(async () => {});
  expect(container.textContent).toBe('ready:B');

  // Start a slower request for snapshot A.
  await act(async () => { root.render(<Probe snapshotId="snap-a" />); });
  await act(async () => {});
  expect(pending.length).toBe(2);
  expect(container.textContent).toBe('loading:B');

  // Switch back to cached snapshot B while A is still in flight.
  await act(async () => { root.render(<Probe snapshotId="snap-b" />); });
  await act(async () => {});
  expect(container.textContent).toBe('ready:B');

  // A's late response must be ignored.
  await act(async () => {
    pending[1].resolve({ success: true, result: { module: 'M2', marker: 'A' } });
  });
  await act(async () => {});
  expect(container.textContent).toBe('ready:B');
});


test('a response for a different module is reported as unavailable', async () => {
  invoke.mockResolvedValue({
    success: true,
    result: { module: 'M1', marker: 'wrong' }
  });

  await render(<Probe snapshotId="snap-1" />);

  expect(container.textContent).toBe('unavailable:');
});
