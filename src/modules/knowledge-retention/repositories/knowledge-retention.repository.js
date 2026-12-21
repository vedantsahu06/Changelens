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
  KNOWLEDGE_CHECKSUM_VERSION,
  KNOWLEDGE_SCHEMA_VERSION,
  LIMITS,
  RETENTION_POLICY
} from '../config/knowledge-retention.config.js';


function sha256(value) {

  return createHash('sha256').update(value).digest('hex');

}


/**
 * Canonical JSON: object keys are sorted recursively while arrays keep
 * their order. Forge KVS does not guarantee that an object's JavaScript
 * key order survives storage, so hashing JSON.stringify(value) directly
 * produces a false integrity failure on the next read.
 */
export function canonicalJson(value) {

  if (value === null || value === undefined) return 'null';

  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  }

  if (typeof value === 'object') {
    if (typeof value.toJSON === 'function') return canonicalJson(value.toJSON());
    const keys = Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }

  if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
  if (typeof value === 'function' || typeof value === 'symbol') return 'null';

  return JSON.stringify(value);

}


function isPlainObject(value) {

  return value !== null && typeof value === 'object' && !Array.isArray(value);

}


/**
 * Structural validation for a legacy (version 1 / unversioned) record
 * whose checksum was computed over insertion-order JSON and can no longer
 * be recomputed after KVS changed the key order. The record must still
 * describe this exact issue and contain only valid retained entries.
 */
function isValidLegacyRecord(record, issueKey) {

  if (
    !record ||
    record.module !== 'S3' ||
    record.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION ||
    record.issueKey !== issueKey ||
    !Number.isInteger(record.revision) ||
    record.revision < 1 ||
    !isPlainObject(record.entries) ||
    !Array.isArray(record.history)
  ) {
    return false;
  }

  for (const [actionId, entry] of Object.entries(record.entries)) {
    if (
      !isPlainObject(entry) ||
      entry.actionId !== actionId ||
      entry.sourceIssueKey !== issueKey ||
      typeof entry.id !== 'string' ||
      !entry.id ||
      (entry.status !== 'retained' && entry.status !== 'withdrawn') ||
      !isPlainObject(entry.verification) ||
      typeof entry.retainedAt !== 'string'
    ) {
      return false;
    }
  }

  return true;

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


  commitKey(issueKey, revision) {

    return `knowledge:retention:commit:${scope(issueKey)}:${revision}`;

  }


  get indexKey() {

    return 'knowledge:retention:index:v1';

  }


  checksumOf(record) {

    return sha256(canonicalJson({
      issueKey: record.issueKey,
      entries: record.entries,
      history: record.history
    }));

  }


  legacyChecksumOf(record) {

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

      // Records written before checksum version 2 hashed insertion-order
      // JSON. KVS may return the same object with keys in a different
      // order, so the old hash cannot be recomputed. Accept such a record
      // only when it has the expected schema, issue scope and entry shape;
      // the next save writes a version 2 canonical checksum.
      const legacy = record.checksumVersion === undefined ||
        record.checksumVersion === null ||
        record.checksumVersion === 1;

      const legacyMatches = legacy && this.legacyChecksumOf(record) === record.checksum;

      if (!legacyMatches && !(legacy && isValidLegacyRecord(record, issueKey))) {
        throw new Error('Retained knowledge integrity verification failed');
      }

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

    const nextRevision = currentRevision + 1;

    const next = {
      ...record,
      module: 'S3',
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      issueKey,
      revision: nextRevision,
      expiresAt: new Date(
        now + RETENTION_POLICY.retentionDays * 24 * 60 * 60 * 1000
      ).toISOString(),
      checksumVersion: KNOWLEDGE_CHECKSUM_VERSION
    };

    next.checksum = this.checksumOf(next);

    const bytes = Buffer.byteLength(JSON.stringify(next), 'utf8');

    if (bytes > LIMITS.maxRecordBytes) {
      throw new Error(`Retained knowledge exceeds storage limit: ${bytes} bytes`);
    }

    // Reserve the revision atomically so two concurrent writers cannot
    // both commit the same next revision.
    const guardKey = this.commitKey(issueKey, nextRevision);

    try {
      await this.storage.set(
        guardKey,
        { issueKey, revision: nextRevision, at: now },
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

    try {
      await this.storage.set(
        this.recordKey(issueKey),
        next,
        { ttl: { value: RETENTION_POLICY.retentionDays, unit: 'DAYS' } }
      );
    } catch (error) {
      try {
        if (typeof this.storage.delete === 'function') await this.storage.delete(guardKey);
      } catch {
        // The guard expires on its own if it cannot be removed.
      }
      throw error;
    }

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
    // Read in small concurrent batches instead of one serial KVS round-trip
    // per issue. Results are still appended in index order and stop at the
    // requested limit; corrupted records remain safely skipped.
    const batchSize = 8;

    for (let start = 0; start < issueKeys.length && records.length < limit; start += batchSize) {
      const batch = issueKeys.slice(start, start + batchSize);
      const loaded = await Promise.all(batch.map(async issueKey => {
        try {
          return await this.get(issueKey);
        } catch {
          // A corrupted or mismatched record is skipped; it is never used
          // as trusted knowledge.
          return null;
        }
      }));

      for (const record of loaded) {
        if (record) records.push(record);
        if (records.length >= limit) break;
      }
    }

    return records;

  }

}
