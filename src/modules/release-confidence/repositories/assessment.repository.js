/**
 * Storage for M5 — Release Confidence reassessment records.
 *
 * Keeps the last two compact assessments ({ current, previous }) per user
 * and issue in Forge Key-Value Storage, so the panel and Rovo can say
 * what changed since the previous assessment. Records hold only condition
 * IDs, titles and gates, the verdict and the score (no source content).
 *
 * The storage key is scoped by a SHA-256 hash of the account and issue,
 * like the M0 snapshot repository, so one user's assessments are never
 * read for another user or another issue.
 */

import { createHash } from 'node:crypto';


export class ReleaseAssessmentRepository {

  constructor({ storage }) {

    if (!storage) {
      throw new Error('Release assessment storage provider is required');
    }

    this.storage = storage;

  }


  getKey(accountId, issueKey) {

    if (!accountId || !issueKey) {
      throw new Error('Release assessment storage requires user and issue context');
    }

    const scope = createHash('sha256')
      .update(JSON.stringify([accountId, issueKey]))
      .digest('hex');

    return `release:assessment:${scope}`;

  }


  async get(accountId, issueKey) {

    const record = await this.storage.get(this.getKey(accountId, issueKey));

    return record && typeof record === 'object' ? record : null;

  }


  async save(accountId, issueKey, record) {

    await this.storage.set(this.getKey(accountId, issueKey), record);

  }

}
