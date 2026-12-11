/**
 * Context map filters: counts and empty states.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILTERS,
  matchesFilter,
  countByFilter,
  emptyStateFor
} from '../static/hello-world/src/components/graph/graphFilters.js';


const node = role => ({ data: { role } });


test('root is always visible, additional nodes count as related work', () => {

  for (const { id } of FILTERS) {
    assert.ok(matchesFilter('root', id));
  }

  assert.ok(matchesFilter('additional', 'related'));
  assert.ok(!matchesFilter('related', 'blocker'));

});


test('PLAT-30: only the root and a downstream bug -> Blockers and Ownership are empty', () => {

  const counts = countByFilter([node('root'), node('related')]);

  assert.deepEqual(counts, { all: 1, blocker: 0, related: 1, ownership: 0 });

  const blockers = emptyStateFor('blocker', counts.blocker, 'PLAT-30');

  assert.equal(blockers.title, 'No issues block this change');
  assert.match(blockers.description, /blocking PLAT-30/);

  assert.equal(emptyStateFor('ownership', counts.ownership, 'PLAT-30').title, 'No ownership information');

  assert.equal(emptyStateFor('related', counts.related, 'PLAT-30'), null);
  assert.equal(emptyStateFor('all', counts.all, 'PLAT-30'), null);

});


test('every filter has an empty state', () => {

  for (const { id } of FILTERS) {
    const state = emptyStateFor(id, 0);
    assert.ok(state.title.length > 0);
    assert.ok(state.description.length > 0);
  }

});
