/**
 * Storage for S2 — Verification Engine records.
 *
 * One verification record per Jira issue (shared by the team, like the
 * approved plan). It holds who verified which action, when, the outcome,
 * the person's note and references to the proof (attachment IDs, issue
 * keys, page IDs, links). It never copies proof content: proof is always
 * shown from its source, as the current user is allowed to see it.
 *
 * Every record carries a `revision`; a mutation states the revision it was
 * made against and a stale revision is rejected, so two people never
 * silently overwrite each other's verification.
 */

import { createHash } from 'node:crypto';


function scope(issueKey) {

  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('Verification storage requires an issue key');
  }

  return createHash('sha256').update(JSON.stringify(['S2', issueKey])).digest('hex');

}


export class VerificationRepository {

  constructor({ storage }) {

    if (!storage) {
      throw new Error('Verification storage provider is required');
    }

    this.storage = storage;

  }


  recordKey(issueKey) {

    return `verification:record:${scope(issueKey)}`;

  }


  commitKey(issueKey, revision) {

    return `verification:record-commit:${scope(issueKey)}:${revision}`;

  }


  async get(issueKey) {

    const record = await this.storage.get(this.recordKey(issueKey));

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

    // Atomic revision reservation: concurrent writers cannot both commit
    // the same next revision.
    const guardKey = this.commitKey(issueKey, nextRevision);

    try {
      await this.storage.set(
        guardKey,
        { issueKey, revision: nextRevision, at: Date.now() },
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
      await this.storage.set(this.recordKey(issueKey), next);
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

}
