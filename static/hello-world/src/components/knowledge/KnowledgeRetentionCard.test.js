// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { invoke } from '@forge/bridge';

import KnowledgeRetentionCard from './KnowledgeRetentionCard';


jest.mock('@forge/bridge', () => ({
  invoke: jest.fn(),
  router: { open: jest.fn(() => Promise.resolve()) }
}));


globalThis.IS_REACT_ACT_ENVIRONMENT = true;


function knowledgeResult(overrides = {}) {
  return {
    status: 'completed',
    summary: {
      headline: '1 verified outcome ready to retain; a person reviews and signs off each one.',
      stage: 'ready-to-retain',
      stageLabel: 'Ready to retain',
      counts: {
        verified: 1,
        retained: 0,
        awaitingRetention: 1,
        withdrawn: 0,
        needsReview: 0,
        sharedOutcomes: 0,
        relevantSharedOutcomes: 0
      }
    },
    data: {
      revision: 0,
      items: [{
        actionId: 'M4:action:test:retry',
        title: 'Retry policy test',
        mustDo: true,
        retentionState: 'awaiting-retention',
        completionCriteria: 'The retry test passes under load.',
        expectedEvidence: 'Passing test report.',
        work: { issueKey: 'PAY-700', visible: true },
        verification: {
          attemptId: 'attempt-1',
          at: '2026-12-12T09:00:00.000Z',
          by: { displayName: 'Riley' },
          selfVerified: false,
          note: 'Replayed 50 times.',
          proofs: [{ kind: 'attachment', kindLabel: 'Attachment', ref: '9001', issueKey: 'PAY-700', title: 'retry-test-report.html' }]
        }
      }],
      needsReview: [],
      outcomes: [],
      connections: [],
      history: [],
      policy: { requireSignOff: true }
    },
    limitations: [],
    ...overrides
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


test('shows the outcome summary and requires explicit sign-off before retaining', async () => {
  invoke.mockResolvedValue({ success: true, revision: 1, message: '"Retry policy test" is retained for future changes.' });
  const onChanged = jest.fn(async () => {});

  await render(
    <KnowledgeRetentionCard
      knowledge={{ status: 'ready', result: knowledgeResult() }}
      mitigation={{ status: 'ready', result: { status: 'completed' }, access: { canRetain: true } }}
      onChanged={onChanged}
    />
  );

  expect(container.textContent).toContain('Knowledge retention');
  expect(container.textContent).toContain('0/1');
  expect(container.textContent).toContain('1 awaiting sign-off');

  await act(async () => { container.querySelector('.cl-tracker-row').click(); });
  await act(async () => { button('Sign off and retain').click(); });
  // The form is open; submitting without sign-off shows the validation error.
  await act(async () => { button('Sign off and retain').click(); });
  expect(invoke).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Confirm that you reviewed this verified outcome');

  const checkbox = container.querySelector('input[type="checkbox"]');
  const textarea = container.querySelector('textarea');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, 'Keep retries idempotent.');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { checkbox.click(); });
  await act(async () => { button('Sign off and retain').click(); });

  expect(invoke).toHaveBeenCalledWith('manageKnowledgeRetention', expect.objectContaining({
    operation: 'retain',
    actionId: 'M4:action:test:retry',
    lesson: 'Keep retries idempotent.',
    signOff: true,
    revision: 0
  }));
  expect(onChanged).toHaveBeenCalled();
});


test('shows a retained outcome with its lesson and lets the person withdraw it', async () => {
  const result = knowledgeResult();
  result.summary.stage = 'retained';
  result.summary.stageLabel = 'Retained';
  result.summary.counts.retained = 1;
  result.summary.counts.awaitingRetention = 0;
  result.data.revision = 1;
  result.data.items[0].retentionState = 'retained';
  result.data.items[0].retained = {
    outcomeId: 'S3:outcome:abc',
    retainedAt: '2026-12-12T10:00:00.000Z',
    retainedBy: { displayName: 'Riley' },
    signOff: { at: '2026-12-12T10:00:00.000Z', by: { displayName: 'Riley' } },
    lesson: 'Keep retries idempotent.'
  };

  invoke.mockResolvedValue({ success: true, revision: 2, message: 'The retained outcome "Retry policy test" was withdrawn.' });
  const onChanged = jest.fn(async () => {});

  await render(
    <KnowledgeRetentionCard
      knowledge={{ status: 'ready', result }}
      mitigation={{ status: 'ready', result: { status: 'completed' }, access: { canRetain: true } }}
      onChanged={onChanged}
    />
  );

  expect(container.textContent).toContain('1/1');

  await act(async () => { container.querySelector('.cl-tracker-row').click(); });
  expect(container.textContent).toContain('Lesson: Keep retries idempotent.');
  await act(async () => { button('Withdraw retained outcome').click(); });

  const input = container.querySelector('input[type="text"]');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Superseded by a newer verification.');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button('Withdraw retained outcome').click(); });

  expect(invoke).toHaveBeenCalledWith('manageKnowledgeRetention', expect.objectContaining({
    operation: 'withdraw',
    actionId: 'M4:action:test:retry',
    reason: 'Superseded by a newer verification.',
    revision: 1
  }));
  expect(onChanged).toHaveBeenCalled();
});
