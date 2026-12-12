/**
 * Resolution Knowledge persistence for M2 — Incident Memory.
 *
 * The PLAT-30 design keeps the Resolution Knowledge Graph as a logical
 * extension "using Forge storage". This repository stores the latest
 * knowledge graph produced by M2 for an issue.
 *
 * Security model: records are scoped to the account and issue that
 * produced them, exactly like M0 context snapshots. The knowledge is
 * derived from content the user was authorised to read, so it is not
 * shared with other users. (An organisation-wide knowledge base would
 * need a permission-aware design and is left to S3 Knowledge Retention.)
 *
 * The storage provider is injected, so tests can use an in-memory map and
 * production uses Forge KVS.
 */

import { createHash } from 'node:crypto';


const RETENTION_DAYS = 30;

const MAX_VALUE_BYTES = 230 * 1024;


function sha256(value) {

  return createHash('sha256').update(value).digest('hex');

}


export class ResolutionKnowledgeRepository {

  constructor({ storage }) {

    if (!storage) {
      throw new Error('Resolution knowledge storage provider is required');
    }

    this.storage = storage;

  }


  getKey(accountId, issueKey) {

    if (!accountId || !issueKey) {
      throw new Error('Resolution knowledge requires user and issue context');
    }

    return `m2:knowledge:${sha256(JSON.stringify([accountId, issueKey]))}`;

  }


  /**
   * Saves the knowledge graph of an M2 result.
   */
  async save(result, accountId, issueKey) {

    const knowledge = result?.data?.resolutionKnowledge;

    if (!knowledge) {
      throw new Error('M2 result does not contain resolution knowledge');
    }

    const savedAt = new Date().toISOString();

    const record = {
      accountId,
      issueKey,
      snapshotId: result.snapshotId,
      analysisVersion: result.metadata?.analysisVersion || null,
      savedAt,
      expiresAt: new Date(
        Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000
      ).toISOString(),
      knowledge: {
        nodes: knowledge.nodes,
        relationships: knowledge.relationships
      }
    };

    const serialized = JSON.stringify(record);

    const bytes = Buffer.byteLength(serialized, 'utf8');

    if (bytes > MAX_VALUE_BYTES) {
      throw new Error(`Resolution knowledge exceeds storage limit: ${bytes} bytes`);
    }

    record.checksum = sha256(JSON.stringify(record.knowledge));

    await this.storage.set(
      this.getKey(accountId, issueKey),
      record,
      { ttl: { value: RETENTION_DAYS, unit: 'DAYS' } }
    );

    return {
      status: 'persisted',
      savedAt,
      relationships: knowledge.relationships.length,
      bytes
    };

  }


  /**
   * Returns the stored knowledge for the caller and issue, or null.
   */
  async get(accountId, issueKey) {

    const record = await this.storage.get(this.getKey(accountId, issueKey));

    if (!record) return null;

    if (record.accountId !== accountId || record.issueKey !== issueKey) {
      throw new Error('Resolution knowledge scope mismatch');
    }

    const expiry = Date.parse(record.expiresAt);

    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return null;
    }

    if (sha256(JSON.stringify(record.knowledge)) !== record.checksum) {
      throw new Error('Resolution knowledge integrity verification failed');
    }

    return record;

  }

}
