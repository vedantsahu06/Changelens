import test from 'node:test';
import assert from 'node:assert/strict';

import { mapWithConcurrency } from '../src/modules/context-discovery/utils/concurrency.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('mapWithConcurrency keeps input order', async () => {
  const result = await mapWithConcurrency([30, 5, 15, 1], 2, async (ms, index) => {
    await sleep(ms);
    return index;
  });

  assert.deepEqual(result, [0, 1, 2, 3]);
});

test('mapWithConcurrency never exceeds the limit', async () => {
  let inFlight = 0;
  let max = 0;

  await mapWithConcurrency(Array.from({ length: 10 }), 3, async () => {
    inFlight += 1;
    max = Math.max(max, inFlight);
    await sleep(2);
    inFlight -= 1;
  });

  assert.equal(max, 3);
});

test('mapWithConcurrency starts the next item as soon as a slot frees up', async () => {
  const startedAt = [];
  const begin = Date.now();

  // With fixed batches of 2, item 2 would wait ~60ms for the slow item 0.
  await mapWithConcurrency([60, 1, 1], 2, async (ms, index) => {
    startedAt[index] = Date.now() - begin;
    await sleep(ms);
  });

  assert.ok(startedAt[2] < 40, `item 2 started after ${startedAt[2]}ms`);
});

test('mapWithConcurrency handles empty input and bad limits', async () => {
  assert.deepEqual(await mapWithConcurrency([], 3, async x => x), []);
  assert.deepEqual(await mapWithConcurrency(null, 3, async x => x), []);
  assert.deepEqual(await mapWithConcurrency([1, 2], 0, async x => x * 2), [2, 4]);
});

test('mapWithConcurrency rejects when a worker throws', async () => {
  await assert.rejects(
    mapWithConcurrency([1, 2], 2, async x => {
      if (x === 2) throw new Error('boom');
      return x;
    }),
    /boom/
  );
});
