import test from 'node:test';

import assert from 'node:assert/strict';

import {
  identifyPostmortems
} from '../src/modules/incident-memory/services/postmortem.service.js';


// A postmortem whose title does not say "postmortem" but whose body does,
// like the demo page "Orders are getting duplicated".
function snapshotWith(content, title = 'Orders are getting duplicated') {
  return {
    context: {
      confluence: {
        documents: [{ id: '2785318', title, content }]
      }
    }
  };
}

const CHANGE = {
  key: 'PLAT-33571',
  mechanisms: ['retry', 'timeout', 'duplicate-processing']
};


test('A body-marked postmortem sharing two failure mechanisms is relevant', () => {

  const postmortems = identifyPostmortems(
    snapshotWith(
      'Postmortem. Customers were charged twice. Root cause: the payment ' +
      'client retried after a gateway timeout without an idempotency key, ' +
      'creating duplicate orders. Lesson: every retry must reuse the ' +
      'original idempotency key.'
    ),
    CHANGE,
    []
  );

  assert.equal(postmortems.length, 1);
  assert.equal(postmortems[0].relevance, 'shared-failure-mechanism');
  assert.ok(postmortems[0].sharedMechanisms.length >= 2);

});


test('A body-marked page sharing only one mechanism stays out', () => {

  const postmortems = identifyPostmortems(
    snapshotWith(
      'Retrospective notes for the billing team. We discussed retry ' +
      'dashboards and on-call rotations.',
      'Billing team notes'
    ),
    CHANGE,
    []
  );

  assert.deepEqual(postmortems, []);

});
