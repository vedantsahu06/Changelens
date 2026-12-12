/**
 * Root cause / fix / lessons parsing from bug and incident write-ups.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractRootCauseStatement,
  extractResolutionStatement,
  extractLessons,
  extractLabelledSections
} from '../src/modules/incident-memory/services/text-analysis.service.js';


const INLINE = [
  'Customers were charged twice.',
  'Root cause: The retry handler resent the charge request without an idempotency key.',
  'Fix: Added idempotency keys to payment retries.',
  'Lessons learned: Always use idempotency keys for payment retries.'
].join('\n');

const HEADINGS = [
  'Customers were charged twice.',
  'Root cause',
  'The retry handler resent the charge request without an idempotency key.',
  'Fix',
  'Added idempotency keys to payment retries.',
  'Lessons learned',
  '- Always use idempotency keys for payment retries.',
  '- Add a regression test for retries after timeouts.'
].join('\n');


test('"Label: text" lines are parsed', () => {

  assert.equal(extractRootCauseStatement(INLINE), 'The retry handler resent the charge request without an idempotency key');
  assert.equal(extractResolutionStatement(INLINE), 'Added idempotency keys to payment retries');
  assert.deepEqual(extractLessons(INLINE), ['Always use idempotency keys for payment retries.']);

});


test('heading-style sections and bullet lessons are parsed', () => {

  assert.equal(extractRootCauseStatement(HEADINGS), 'The retry handler resent the charge request without an idempotency key');
  assert.equal(extractResolutionStatement(HEADINGS), 'Added idempotency keys to payment retries');
  assert.deepEqual(extractLessons(HEADINGS), [
    'Always use idempotency keys for payment retries.',
    'Add a regression test for retries after timeouts.'
  ]);

});


test('labels on one line do not swallow each other', () => {

  const text = 'Root Cause: retry timeout too short. Fix: added idempotency key. Lessons Learned: test retries under load.';

  assert.equal(extractRootCauseStatement(text), 'retry timeout too short');
  assert.equal(extractResolutionStatement(text), 'added idempotency key');
  assert.deepEqual(extractLessons(text), ['test retries under load.']);

});


test('ordinary prose is not mistaken for a section', () => {

  const sections = extractLabelledSections('We will fix the checkout flow next sprint and review the resolution with QA.');

  assert.deepEqual(sections, { rootCause: null, fix: null, lessons: null });

});
