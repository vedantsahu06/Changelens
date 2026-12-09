// import { kvs } from '@forge/kvs';

import {
  randomUUID,
  createHash
} from 'node:crypto';

import {
  gzipSync,
  gunzipSync
} from 'node:zlib';


const RETENTION_DAYS = 7;

const MAX_VALUE_BYTES = 230 * 1024;


function sha256(value) {

  return createHash('sha256')
    .update(value)
    .digest('hex');
}


export class SnapshotRepository {

    constructor({ storage }) {

  if (!storage) {
    throw new Error(
      'Snapshot storage provider is required'
    );
  }

  this.storage = storage;
}

  getScopeKey(accountId, issueKey) {

    if (!accountId || !issueKey) {

      throw new Error(
        'Snapshot storage requires user and issue context'
      );
    }

    return sha256(
      JSON.stringify([accountId, issueKey])
    );
  }


  getSnapshotKey(
    accountId,
    issueKey,
    snapshotId
  ) {

    const scope = this.getScopeKey(
      accountId,
      issueKey
    );

    return `context:snapshot:${scope}:${snapshotId}`;
  }


  getLatestKey(accountId, issueKey) {

    const scope = this.getScopeKey(
      accountId,
      issueKey
    );

    return `context:latest:${scope}`;
  }


  async save(snapshot, accountId) {

    const issueKey =
      snapshot.context?.jira?.issue?.key;

    const snapshotId = randomUUID();

    const createdAt =
      new Date().toISOString();

    const expiresAt = new Date(
      Date.now() +
      RETENTION_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();


    const serialized =
      JSON.stringify(snapshot);

    const compressed =
      gzipSync(Buffer.from(serialized, 'utf8'));

    const payload =
      compressed.toString('base64');


    const record = {

      snapshotId,

      issueKey,

      accountId,

      schemaVersion:
        snapshot.schemaVersion || '1.0.0',

      createdAt,

      expiresAt,

      encoding: 'gzip-base64',

      checksum: sha256(serialized),

      sizeBytes:
        Buffer.byteLength(serialized, 'utf8'),

      compressedBytes: compressed.length,

      payload
    };


    const storedBytes = Buffer.byteLength(
      JSON.stringify(record),
      'utf8'
    );


    if (storedBytes > MAX_VALUE_BYTES) {

      throw new Error(
        `Snapshot exceeds storage limit: ${
          storedBytes
        } bytes`
      );
    }


    const snapshotKey = this.getSnapshotKey(
      accountId,
      issueKey,
      snapshotId
    );


    const storageOptions = {
      ttl: {
        value: RETENTION_DAYS,
        unit: 'DAYS'
      }
    };


    // Write a new immutable snapshot.

    await this.storage.set(
      snapshotKey,
      record,
      {
        ...storageOptions,
        keyPolicy: 'FAIL_IF_EXISTS'
      }
    );


    // Update the latest snapshot pointer.

    await this.storage.set(

      this.getLatestKey(accountId, issueKey),

      {
        snapshotId,
        issueKey,
        createdAt,
        expiresAt
      },

      storageOptions
    );


    return {

      snapshotId,

      issueKey,

      schemaVersion: record.schemaVersion,

      createdAt,

      expiresAt,

      sizeBytes: record.sizeBytes,

      compressedBytes:
        record.compressedBytes,

      storedBytes,

      status: 'persisted'
    };
  }


  async get(
    accountId,
    issueKey,
    snapshotId
  ) {

    const key = this.getSnapshotKey(
      accountId,
      issueKey,
      snapshotId
    );

    const record = await this.storage.get(key);

    if (!record) {
      return null;
    }


    // Enforce scope and ownership.

    if (
      record.accountId !== accountId ||
      record.issueKey !== issueKey ||
      record.snapshotId !== snapshotId
    ) {

      throw new Error(
        'Snapshot scope mismatch'
      );
    }


    // Forge expiry deletion is asynchronous.

    const expiry = Date.parse(
      record.expiresAt
    );

    if (
      !Number.isFinite(expiry) ||
      expiry <= Date.now()
    ) {
      return null;
    }


    const serialized = gunzipSync(

      Buffer.from(
        record.payload,
        'base64'
      )

    ).toString('utf8');


    if (
      sha256(serialized) !== record.checksum
    ) {

      throw new Error(
        'Snapshot integrity verification failed'
      );
    }


    return {

      snapshotId: record.snapshotId,

      createdAt: record.createdAt,

      expiresAt: record.expiresAt,

      snapshot: JSON.parse(serialized)
    };
  }


  async getLatest(accountId, issueKey) {

    const pointer = await this.storage.get(

      this.getLatestKey(
        accountId,
        issueKey
      )

    );


    if (!pointer) {
      return null;
    }


    return this.get(
      accountId,
      issueKey,
      pointer.snapshotId
    );
  }
}