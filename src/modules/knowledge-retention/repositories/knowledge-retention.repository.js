/**
 * Storage for S3 — Knowledge Retention.
 *
 * The store is shared by the team on this site (organisation-wide), one
 * record per source Jira issue plus a small index of issues that have a
 * record. A record holds retained verified outcomes and an audit history.
 *
 * Security and integrity:
 *   - records are never trusted blindly: the issue key, schema, checksum
 *     and expiry are verified on read;
 *   - writes are revisioned; a stale revision is rejected so two people
 *     never silently overwrite each other's retained knowledge;
 *   - the value size is bounded before writing, and TTL retention is set
 *     from the S3 policy.
 *
 * Permission filtering (whether the current user may open the source
 * issue) happens in the workflow loader / request handler as the user;
 * this repository only persists and verifies the stored records.
 */

import { createHash } from 'node:crypto';

import {
  KNOWLEDGE_SCHEMA_VERSION,
  LIMITS,
  RETENTION_POLICY
} from '../config/knowledge-retention.config.js';


function sha256(value) {

  return createHash('sha256').update(value).digest('hex');

}


function scope(issueKey) {

  if (typeof issueKey !== 'string' || !issueKey.trim()) {
    throw new Error('Knowledge retention storage requires an issue key');
  }

  return sha256(JSON.stringify(['S3', issueKey]));

}


export class KnowledgeRetentionRepository {

  constructor({ storage }) {

    if (!storage) {
      throw new Error('Knowledge retention storage provider is required');
    }

    this.storage = storage;

  }


  recordKey(issueKey) {

    return `knowledge:retention:record:${scope(issueKey)}`;

  }


  get indexKey() {

    return 'knowledge:retention:index:v1';

  }


  checksumOf(record) {

    return sha256(JSON.stringify({
      issueKey: record.issueKey,
      entries: record.entries,
      history: record.history
    }));

  }


  /**
   * Returns the retained knowledge record for an issue, or null when none
   * exists or it has expired.
   */
  async get(issueKey) {

    const record = await this.storage.get(this.recordKey(issueKey));

    if (!record) return null;

    if (
      record.module !== 'S3' ||
      record.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION ||
      record.issueKey !== issueKey
    ) {
      throw new Error('Retained knowledge scope mismatch');
    }

    const expiry = Date.parse(record.expiresAt);

    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return null;
    }

    if (this.checksumOf(record) !== record.checksum) {
      throw new Error('Retained knowledge integrity verification failed');
    }

    return record;

  }


  /**
   * Saves a record if nobody saved a newer revision since expectedRevision.
   * Returns { saved: true, record } or { saved: false, current }.
   */
  async save(issueKey, record, expectedRevision) {

    const current = await this.get(issueKey);

    const currentRevision = current?.revision ?? 0;

    if (currentRevision !== (expectedRevision ?? 0)) {
      return { saved: false, current };
    }

    const now = Date.now();

    const next = {
      ...record,
      module: 'S3',
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      issueKey,
      revision: currentRevision + 1,
      expiresAt: new Date(
        now + RETENTION_POLICY.retentionDays * 24 * 60 * 60 * 1000
      ).toISOString()
    };

    next.checksum = this.checksumOf(next);

    const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8');

    if (bytes > LIMITS.maxRecordBytes) {
      throw new Error(`Retained knowledge exceeds storage limit: ${bytes} bytes`);
    }

    await this.storage.set(
      this.recordKey(issueKey),
      next,
      { ttl: { value: RETENTION_POLICY.retentionDays, unit: 'DAYS' } }
    );

    try {
      await this.addToIndex(issueKey, next.updatedAt);
    } catch {
      // The record is stored; the index is best effort. A later save
      // refreshes it. Reads of this issue still work directly.
    }

    return { saved: true, record: next };

  }


  async addToIndex(issueKey, updatedAt) {

    const current = await this.storage.get(this.indexKey);

    const entries = Array.isArray(current?.issueKeys) ? current.issueKeys : [];

    const byKey = new Map(
      entries
        .filter(item => item && typeof item.issueKey === 'string')
        .map(item => [item.issueKey, item])
    );

    byKey.set(issueKey, { issueKey, updatedAt: updatedAt || new Date().toISOString() });

    const issueKeys = [...byKey.values()]
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')))
      .slice(0, LIMITS.maxIndexIssues);

    await this.storage.set(this.indexKey, {
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      module: 'S3',
      issueKeys,
      updatedAt: new Date().toISOString()
    });

  }


  /**
   * Returns every readable record listed in the index (most recently
   * updated first), skipping records that expired or failed integrity
   * checks. Callers still need to filter by the current user's access.
   */
  async listActiveRecords({ limit = LIMITS.maxSharedOutcomes + 10 } = {}) {

    const index = await this.storage.get(this.indexKey);

    const issueKeys = (Array.isArray(index?.issueKeys) ? index.issueKeys : [])
      .map(item => item?.issueKey)
      .filter(key => typeof key === 'string' && key.trim());

    const records = [];

    for (const issueKey of issueKeys) {

      if (records.length >= limit) break;

      try {

        const record = await this.get(issueKey);

        if (record) records.push(record);

      } catch {
        // A corrupted or mismatched record is skipped; it is never used
        // as trusted knowledge.
      }

    }

    return records;

  }

}
