// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';

import { useReleaseAnalysis } from './useReleaseAnalysis';


jest.mock('@forge/bridge', () => ({
  invoke: jest.fn()
}));


globalThis.IS_REACT_ACT_ENVIRONMENT = true;


function Probe({ snapshotId }) {
  const state = useReleaseAnalysis(snapshotId);
  return (
    <div>
      {[
        `governance:${state.governance.status}:${state.governance.result?.module || ''}`,
        `remediation:${state.remediation.status}:${state.remediation.result?.module || ''}`,
        `release:${state.releaseConfidence.status}:${state.releaseConfidence.result?.module || ''}`,
        `mitigation:${state.mitigation.status}`,
        `verification:${state.verification.status}`,
        `knowledge:${state.knowledge.status}`
      ].join('|')}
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


test('carries the governance result from the single release analysis response', async () => {
  invoke.mockResolvedValue({
    success: true,
    result: { module: 'M5', status: 'completed' },
    remediation: { module: 'M4', status: 'completed' },
    governance: { module: 'M3', status: 'completed' },
    mitigation: { module: 'S1', status: 'completed' },
    verification: { module: 'S2', status: 'completed' },
    knowledge: { module: 'S3', status: 'completed' },
    mitigationAccess: { canApprove: true, checked: true }
  });

  await act(async () => {
    root.render(<Probe snapshotId="snap-1" />);
  });
  await act(async () => {});

  expect(invoke).toHaveBeenCalledWith('analyzeReleaseConfidence', { snapshotId: 'snap-1' });
  expect(container.textContent).toBe(
    'governance:ready:M3|remediation:ready:M4|release:ready:M5|mitigation:ready|verification:ready|knowledge:ready'
  );
});


test('treats a response without governance as unavailable', async () => {
  invoke.mockResolvedValue({
    success: true,
    result: { module: 'M5', status: 'completed' },
    remediation: { module: 'M4', status: 'completed' },
    mitigation: { module: 'S1', status: 'completed' },
    verification: { module: 'S2', status: 'completed' },
    knowledge: { module: 'S3', status: 'completed' },
    mitigationAccess: { canApprove: false, checked: false }
  });

  await act(async () => {
    root.render(<Probe snapshotId="snap-1" />);
  });
  await act(async () => {});

  expect(container.textContent).toContain('governance:unavailable:');
});
