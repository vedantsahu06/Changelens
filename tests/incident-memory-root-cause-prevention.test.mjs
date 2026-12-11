/**
 * Prevention checks driven by the written root cause of a past failure.
 *
 * A change to payment retries does not mention idempotency, but the linked
 * past failure says "Root cause: retry was not idempotent." The
 * idempotency check must be proposed, and ranked first.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeIncidentMemory
} from '../src/modules/incident-memory/index.js';

import {
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';

import {
  platSnapshot
} from './fixtures/plat-30-snapshot.mjs';


function analyzeRetryChange(bugDescription) {

  return analyzeIncidentMemory({
    snapshotId: TEST_SNAPSHOT_ID,
    snapshot: platSnapshot({
      relationship: 'relates to',
      bugCreatedOffset: -40,
      bugStatus: 'Done',
      bugStatusCategory: 'done',
      bugPriority: 'High',
      bugSummary: 'Duplicate charge after payment retry timeout',
      bugDescription,
      storySummary: 'Modify payment retry mechanism',
      storyDescription: 'Change how payment retries are scheduled after a gateway timeout.'
    })
  });

}


test('a root cause naming idempotency ranks the idempotency check first', () => {

  const result = analyzeRetryChange('Root cause: retry was not idempotent. Fix: added idempotency key.');

  const checks = result.data.preventionChecks;

  assert.equal(checks[0].title, 'Idempotency regression test');
  assert.equal(checks[0].mechanism, 'duplicate-processing');
  assert.equal(checks[0].priority, 'high');
  assert.equal(checks[0].basis, 'historical-root-cause');

  const finding = result.findings.find(item => item.category === 'prior-failure');

  assert.match(finding.recommendation, /Prevention: Idempotency regression test;/);

});


test('without a written root cause, the check list follows the change', () => {

  const result = analyzeRetryChange('');

  const titles = result.data.preventionChecks.map(check => check.title);

  assert.ok(titles.includes('Retry policy test'));
  assert.ok(result.data.preventionChecks.every(check => check.basis !== 'historical-root-cause'));

});
