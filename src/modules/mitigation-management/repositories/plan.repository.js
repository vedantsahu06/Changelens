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
 *   - Creating Jira work takes a short-lived lock per issue, so a double
 *     click or two people pressing "Create" at once cannot create the same
 *     work twice. The lock expires on its own if a request dies.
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

    const next = { ...record, issueKey, revision: currentRevision + 1 };

    await this.storage.set(this.planKey(issueKey), next);

    return { saved: true, record: next };

  }


  async remove(issueKey) {

    await this.storage.delete(this.planKey(issueKey));

  }


  /**
   * Takes the per-issue work lock. Returns a token, or null when another
   * request holds a lock that has not expired.
   */
  async acquireLock(issueKey) {

    const key = this.lockKey(issueKey);

    const existing = await this.storage.get(key);

    if (existing?.token && this.now() - (existing.at || 0) < this.lockTtlMs) {
      return null;
    }

    const token = randomUUID();

    await this.storage.set(key, { token, at: this.now() });

    // Read back: if another request wrote its token in between, only one
    // of them sees its own token and proceeds.
    const confirmed = await this.storage.get(key);

    return confirmed?.token === token ? token : null;

  }


  async releaseLock(issueKey, token) {

    const key = this.lockKey(issueKey);

    try {

      const existing = await this.storage.get(key);

      if (existing?.token === token) {
        await this.storage.delete(key);
      }

    } catch {
      // The lock expires on its own.
    }

  }

}
