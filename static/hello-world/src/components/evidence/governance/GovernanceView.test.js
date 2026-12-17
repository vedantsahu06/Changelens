// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';

import GovernanceView from './GovernanceView';


jest.mock('@forge/bridge', () => ({
  invoke: jest.fn(),
  router: { open: jest.fn(() => Promise.resolve()) }
}));


globalThis.IS_REACT_ACT_ENVIRONMENT = true;


const ACTIONS = {
  assignOwner: true, start: true, block: true, reset: false, submitEvidence: true,
  requestVerification: false, verifyEvidence: false, acknowledgeRisk: true, recordReview: false,
  createMitigationTask: true, retryTaskLink: false, waive: false
};

function obligation(fields = {}) {
  return {
    id: 'm3:missing-validation-evidence:validation-code-change-tests-a9c29d764e',
    ruleKey: 'MISSING_VALIDATION_EVIDENCE',
    ruleName: 'Missing validation evidence',
    category: 'validation-evidence',
    severity: 'medium',
    status: 'REQUIRED',
    basis: 'policy',
    sourceModule: 'M3',
    title: 'Provide test evidence for the code change',
    description: 'Project policy requires evidence for this validation activity.',
    owner: { accountId: null, assignmentStatus: 'unassigned' },
    evidenceCounts: { verified: 0, submitted: 0 },
    missingEvidence: ['validation-evidence'],
    detection: { state: 'active' },
    mitigationTask: null,
    restricted: false,
    updatedAt: '2026-06-01T00:00:00.000Z',
    availableActions: ACTIONS,
    ...fields
  };
}

function overview(fields = {}) {
  return {
    success: true,
    evaluated: true,
    issueKey: 'CHG-1',
    viewerAccountId: 'acc-me',
    summary: { total: 2, open: 2, openHigh: 1, openCritical: 0, verified: 0, waived: 0, unassigned: 2, blocked: 0, pendingVerification: 0 },
    obligations: [
      obligation(),
      obligation({
        id: 'm3:unresolved-dependency:issue-dep-1-0123456789',
        ruleKey: 'UNRESOLVED_DEPENDENCY',
        ruleName: 'Unresolved dependency',
        category: 'dependency',
        severity: 'high',
        title: 'Resolve or assess dependency DEP-1'
      })
    ],
    lastEvaluation: { evaluatedAt: '2026-06-01T00:00:00.000Z', evaluatedBy: 'acc-me', limitations: [], policySource: 'default' },
    permissions: { canView: true, canEdit: true, canCreateTasks: true, canAdminister: false },
    people: [],
    ...fields
  };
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

function button(text) {
  return [...container.querySelectorAll('button')].find(item => item.textContent.trim() === text);
}

async function click(element) {
  await act(async () => { element.click(); });
  await act(async () => {});
}


test('shows the empty state and evaluates on request', async () => {
  invoke.mockImplementation(async name => {
    if (name === 'getGovernanceOverview') return overview({ evaluated: false, obligations: [], summary: { total: 0 } });
    if (name === 'evaluateGovernance') return { ...overview(), changes: { created: 2, updated: 0 } };
    return { success: false };
  });

  await render(<GovernanceView snapshotId="snap-1" />);

  expect(container.textContent).toContain('Governance has not been evaluated for this change');

  await click(button('Evaluate governance'));

  expect(invoke).toHaveBeenCalledWith('evaluateGovernance', { snapshotId: 'snap-1' });
  expect(container.textContent).toContain('Evaluation complete: 2 new');
  expect(container.textContent).toContain('Provide test evidence for the code change');
});

test('shows counts and filters obligations', async () => {
  invoke.mockResolvedValue(overview());

  await render(<GovernanceView snapshotId="snap-1" />);

  expect(container.textContent).toContain('2 of 2 obligations');

  const severity = container.querySelector('select[aria-label="Severity"]');

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(severity, 'high');
    severity.dispatchEvent(new Event('change', { bubbles: true }));
  });

  expect(container.textContent).toContain('1 of 2 obligations');
  expect(container.textContent).toContain('Resolve or assess dependency DEP-1');
  expect(container.textContent).not.toContain('Provide test evidence for the code change');
});

test('reports a load failure with a retry', async () => {
  invoke.mockResolvedValue({ success: false, error: { message: 'The issue is unavailable or you cannot access it.' } });

  await render(<GovernanceView snapshotId="snap-1" />);

  expect(container.textContent).toContain('The issue is unavailable or you cannot access it.');
  expect(button('Try again')).toBeTruthy();
});

test('read-only users cannot evaluate', async () => {
  invoke.mockResolvedValue(overview({ permissions: { canView: true, canEdit: false } }));

  await render(<GovernanceView snapshotId="snap-1" />);

  expect(button('Re-evaluate')).toBeUndefined();
});

test('creating a Jira task requires an explicit confirmation', async () => {
  const detail = { ...obligation(), recommendation: 'Attach a test run.', completionCriteria: ['A test run is attached.'], requiredEvidence: [{ id: 'validation-evidence', description: 'Evidence.', acceptedTypes: ['test-execution'] }], evidence: [], acknowledgements: [], activity: [], facts: {} };

  invoke.mockImplementation(async name => {
    if (name === 'getGovernanceOverview') return overview({ obligations: [obligation()] });
    if (name === 'getGovernanceObligation') return { success: true, obligation: detail };
    if (name === 'createMitigationTask') {
      return {
        success: true,
        created: true,
        linked: true,
        obligation: { ...detail, mitigationTask: { issueKey: 'CHG-101', issueUrl: '/browse/CHG-101', linkStatus: 'linked' } }
      };
    }
    return { success: false };
  });

  await render(<GovernanceView snapshotId="snap-1" />);

  await click(button('Details'));

  expect(container.textContent).toContain('A test run is attached.');

  await click(button('Create Jira task'));

  // Nothing is created until the user confirms.
  expect(invoke).not.toHaveBeenCalledWith('createMitigationTask', expect.anything());
  expect(container.textContent).toContain('Completing the task does not verify this obligation');

  await click(button('Create task'));

  expect(invoke).toHaveBeenCalledWith('createMitigationTask', {
    obligationId: obligation().id,
    confirm: true
  });

  expect(container.textContent).toContain('CHG-101 was created and linked.');
});

test('restricted obligations show no details', async () => {
  invoke.mockImplementation(async name => {
    if (name === 'getGovernanceOverview') {
      return overview({ obligations: [obligation({ restricted: true, title: 'Restricted obligation' })] });
    }
    if (name === 'getGovernanceObligation') {
      return { success: true, obligation: { ...obligation(), restricted: true } };
    }
    return { success: false };
  });

  await render(<GovernanceView snapshotId="snap-1" />);

  await click(button('Details'));

  expect(container.textContent).toContain('Details are hidden');
});
