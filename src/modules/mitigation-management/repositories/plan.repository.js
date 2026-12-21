/**
 * Storage for S1 — Mitigation Management plan records.
 *
 * One approved mitigation plan is kept per Jira issue (not per user): the
 * plan, its owners and the Jira work it created belong to the change and
 * are shared by everyone working on it. Records hold plan wording, owners,
 * due dates, Jira keys and an audit history. They never hold evidence
 * content (page text, incident descriptions), so nothing is stored that
 * the Jira issue and its subtasks would not show anyway.
 *
 * Concurrency:
 *   - Every record carries a `revision`. Mutations state the revision they
 *     were made against; a stale revision is rejected (optimistic
 *     concurrency), so two engineers never silently overwrite each other.
 *   - Creating Jira work takes a short-lived lock per issue, acquired with
 *     an atomic create-if-absent write (`FAIL_IF_EXISTS`), so a double
 *     click or two people pressing "Create" at once cannot both acquire
 *     it and create the same work twice. Expired locks are reclaimed with
 *     an atomic cleanup marker. Release verifies ownership (best effort,
 *     because Forge KVS has no compare-and-delete). The lock expires on
 *     its own if a request dies; Jira idempotency labels recover work an
 *     interrupted request already created.
 *
 * Keys are scoped by a SHA-256 hash of the issue key, like the other
 * ChangeLens repositories.
 */

import { createHash, randomUUID } from 'node:crypto';

import { LIMITS } from '../config/mitigation.config.js';


function scope(issueKey) {

  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('Mitigation plan storage requires an issue key');
  }

  return createHash('sha256').update(JSON.stringify(['S1', issueKey])).digest('hex');

}


export class MitigationPlanRepository {

  constructor({ storage, now = () => Date.now(), lockTtlMs = LIMITS.lockTtlMs }) {

    if (!storage) {
      throw new Error('Mitigation plan storage provider is required');
    }

    this.storage = storage;

    this.now = now;

    this.lockTtlMs = lockTtlMs;

  }


  planKey(issueKey) {

    return `mitigation:plan:${scope(issueKey)}`;

  }


  lockKey(issueKey) {

    return `mitigation:lock:${scope(issueKey)}`;

  }


  lockReclaimKey(issueKey, token) {

    return `mitigation:lock-reclaim:${scope(issueKey)}:${String(token || 'legacy')}`;

  }


  commitKey(issueKey, revision) {

    return `mitigation:plan-commit:${scope(issueKey)}:${revision}`;

  }


  lockTtlOptions() {

    // Forge KVS TTL accepts whole seconds; never write a zero duration.
    return {
      value: Math.max(1, Math.ceil(this.lockTtlMs / 1000)),
      unit: 'SECONDS'
    };

  }


  lockIsFresh(lock, now) {

    return Boolean(
      lock?.token &&
      Number.isFinite(lock.at) &&
      now - lock.at < this.lockTtlMs
    );

  }


  async get(issueKey) {

    const record = await this.storage.get(this.planKey(issueKey));

    // Ignore anything that is not a plan for this issue (defensive: a
    // record is only ever written by save() below).
    return record && typeof record === 'object' && record.issueKey === issueKey
      ? record
      : null;

  }


  /**
   * Saves a record if nobody saved a newer one since `expectedRevision`.
   * Returns { saved: true, record } or { saved: false, current }.
   */
  async save(issueKey, record, expectedRevision) {

    const current = await this.get(issueKey);

    const currentRevision = current?.revision ?? 0;

    if (currentRevision !== (expectedRevision ?? 0)) {
      return { saved: false, current };
    }

    const nextRevision = currentRevision + 1;

    // Reserve this revision atomically before writing the record. Two
    // requests that both read revision N cannot both reserve N+1, so the
    // loser returns a conflict instead of silently overwriting the winner.
    const guardKey = this.commitKey(issueKey, nextRevision);

    try {
      await this.storage.set(
        guardKey,
        { issueKey, revision: nextRevision, at: this.now() },
        {
          keyPolicy: 'FAIL_IF_EXISTS',
          ttl: { value: 1, unit: 'DAYS' }
        }
      );
    } catch (error) {
      const existing = await this.storage.get(guardKey).catch(() => null);

      if (existing) {
        const latest = await this.get(issueKey).catch(() => null);
        return { saved: false, current: latest || current };
      }

      throw error;
    }

    const next = { ...record, issueKey, revision: nextRevision };

    try {
      await this.storage.set(this.planKey(issueKey), next);
    } catch (error) {
      try {
        if (typeof this.storage.delete === 'function') await this.storage.delete(guardKey);
      } catch {
        // The guard expires on its own if it cannot be removed.
      }
      throw error;
    }

    return { saved: true, record: next };

  }


  async remove(issueKey) {

    const record = await this.get(issueKey).catch(() => null);

    await this.storage.delete(this.planKey(issueKey));

    // A withdrawn plan restarts at revision 1 when approved again. Release
    // the revision guard keys created by the withdrawn plan so the next
    // approval is not rejected as a conflict for up to 24 hours. Guard keys
    // above the withdrawn revision belong to a concurrent writer and are
    // deliberately left untouched.
    const revision = Number(record?.revision);
    if (Number.isInteger(revision) && revision > 0 && typeof this.storage.delete === 'function') {
      const keys = [];
      for (let index = 1; index <= revision; index += 1) {
        keys.push(this.commitKey(issueKey, index));
      }
      await Promise.allSettled(keys.map(key => this.storage.delete(key)));
    }

  }


  /**
   * Takes the per-issue work lock. Returns a token, or null when another
   * request holds a lock that has not expired.
   *
   * Acquisition uses an atomic create-if-absent write (`FAIL_IF_EXISTS`)
   * so two concurrent callers can never both receive a token. If an old
   * lock has expired, a short-lived reclaim marker reserves the cleanup
   * so one caller removes it and retries the same atomic create.
   */
  async acquireLock(issueKey) {

    const key = this.lockKey(issueKey);

    const token = randomUUID();

    const now = this.now();

    const record = { token, at: now };

    const createOptions = {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: this.lockTtlOptions()
    };

    try {
      await this.storage.set(key, record, createOptions);
      return token;
    } catch (error) {
      const existing = await this.storage.get(key).catch(() => null);

      if (!existing) {
        // A storage failure rather than a held lock.
        throw error;
      }

      if (this.lockIsFresh(existing, now)) {
        return null;
      }

      // The lock has expired. Reserve the cleanup atomically so only one
      // caller deletes the stale lock and retries the create.
      const reclaimKey = this.lockReclaimKey(issueKey, existing.token);

      let reclaimer = false;

      try {
        await this.storage.set(
          reclaimKey,
          { token, at: now },
          {
            keyPolicy: 'FAIL_IF_EXISTS',
            ttl: this.lockTtlOptions()
          }
        );
        reclaimer = true;
      } catch (reclaimError) {
        const claimed = await this.storage.get(reclaimKey).catch(() => null);

        if (claimed) return null;

        throw reclaimError;
      }

      try {
        const latest = await this.storage.get(key);

        if (!latest || this.lockIsFresh(latest, this.now())) {
          return null;
        }

        await this.storage.delete(key);
      } finally {
        if (reclaimer) {
          await Promise.resolve(this.storage.delete?.(reclaimKey)).catch(() => {});
        }
      }

      try {
        await this.storage.set(key, record, createOptions);
        return token;
      } catch (createError) {
        const winner = await this.storage.get(key).catch(() => null);

        if (winner) return null;

        throw createError;
      }
    }

  }


  async releaseLock(issueKey, token) {

    const key = this.lockKey(issueKey);

    if (!token) return false;

    try {

      const existing = await this.storage.get(key);

      if (
        existing?.token !== token ||
        !this.lockIsFresh(existing, this.now())
      ) {
        return false;
      }

      // Re-check ownership immediately before deleting. Forge KVS has no
      // compare-and-delete, so this remains best-effort: a lock that
      // expires between these reads is left to its TTL instead of being
      // deleted by a caller that may no longer own it.
      const confirmed = await this.storage.get(key);

      if (
        confirmed?.token !== token ||
        !this.lockIsFresh(confirmed, this.now())
      ) {
        return false;
      }

      await this.storage.delete(key);

      return true;

    } catch {
      // The lock expires on its own.
      return false;
    }

  }

}
