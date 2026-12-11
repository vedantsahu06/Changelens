/**
 * Maps `items` through an async `worker` with at most `limit` calls in
 * flight, and returns the results in the same order as `items`.
 *
 * Unlike processing fixed batches with `Promise.all`, a pool starts the next
 * item as soon as any worker finishes, so one slow request no longer holds
 * up the rest of its batch.
 *
 * The worker should handle its own errors; an uncaught rejection rejects the
 * whole call, just like `Promise.all`.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit   Maximum concurrent calls (values below 1 mean 1).
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);

  const size = Math.max(
    1,
    Math.min(Math.floor(limit) || 1, list.length)
  );

  let next = 0;

  async function run() {
    while (next < list.length) {
      const index = next;
      next += 1;
      results[index] = await worker(list[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: list.length ? size : 0 }, run)
  );

  return results;
}
