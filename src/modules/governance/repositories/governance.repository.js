/**
 * Persistence for M3 governance state (Forge Key-Value Storage).
 *
 * Governance state is shared team state, so it is stored per Jira issue
 * (by issue ID, which is stable across key changes), not per user. Forge
 * storage is isolated per installation, which provides tenant isolation;
 * issue isolation comes from the issue ID in every key and from the
 * identity check on read.
 *
 * Concurrency: each state version is written to its own key with
 * keyPolicy FAIL_IF_EXISTS. Two requests that both read revision N and
 * try to write N+1 cannot both succeed; the loser receives a
 * GovernanceConflictError and the service retries on fresh state. A small
 * "head" pointer records the latest revision; readers also probe the next
 * revisions so an interrupted write is never lost. The last few revisions
 * are retained (older ones are deleted).
 *
 * Records are gzip-compressed with a checksum, like context snapshots.
 * Only references and metadata are stored, never source document content.
 */

import { createHash } from 'node:crypto';

import { gzipSync, gunzipSync } from 'node:zlib';

import {
  GOVERNANCE_SCHEMA_VERSION
} from '../config/governance.config.js';


const MAX_VALUE_BYTES = 230 * 1024;

const ISSUE_ID_PATTERN = /^[1-9][0-9]{0,17}$/;

const PROJECT_ID_PATTERN = /^[1-9][0-9]{0,17}$/;

// Revisions kept behind the latest (see saveState).
const RETAINED_REVISIONS = 5;

// Task-creation locks expire on their own if a request dies mid-way.
const TASK_LOCK_TTL_SECONDS = 120;


export class GovernanceConflictError extends Error {
  constructor(message = 'Governance state was changed by another request.') {
    super(message);
    this.name = 'GovernanceConflictError';
    this.code = 'GOVERNANCE_CONFLICT';
  }
}


function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function requireIssueId(issueId) {
  if (typeof issueId !== 'string' || !ISSUE_ID_PATTERN.test(issueId)) {
    throw new Error('Governance storage requires a valid Jira issue ID.');
  }
}

function encode(value) {
  const serialized = JSON.stringify(value);
  const compressed = gzipSync(Buffer.from(serialized, 'utf8'));

  return {
    encoding: 'gzip-base64',
    checksum: sha256(serialized),
    sizeBytes: Buffer.byteLength(serialized, 'utf8'),
    payload: compressed.toString('base64')
  };
}

function decode(record) {
  const serialized = gunzipSync(Buffer.from(record.payload, 'base64')).toString('utf8');

  if (sha256(serialized) !== record.checksum) {
    throw new Error('Governance record integrity verification failed.');
  }

  return JSON.parse(serialized);
}


export class GovernanceRepository {

  constructor({ storage }) {
    if (!storage) {
      throw new Error('Governance storage provider is required.');
    }

    this.storage = storage;
  }


  headKey(issueId) {
    requireIssueId(issueId);
    return `governance:v1:issue:${issueId}:head`;
  }

  revisionKey(issueId, revision) {
    requireIssueId(issueId);
    return `governance:v1:issue:${issueId}:rev:${revision}`;
  }

  policyKey(projectId) {
    if (typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) {
      throw new Error('Governance policy storage requires a valid Jira project ID.');
    }

    return `governance:v1:policy:project:${projectId}`;
  }

  taskLockKey(issueId, obligationId) {
    requireIssueId(issueId);
    return `governance:v1:task-lock:${sha256(`${issueId}:${obligationId}`).slice(0, 40)}`;
  }


  async readRevision(issueId, revision) {
    const record = await this.storage.get(this.revisionKey(issueId, revision));

    if (!record) return null;

    if (record.issueId !== issueId || record.revision !== revision) {
      throw new Error('Governance record scope mismatch.');
    }

    const state = decode(record);

    if (state.issueId !== issueId) {
      throw new Error('Governance record scope mismatch.');
    }

    return state;
  }


  /**
   * Latest governance state for an issue, or null when none exists.
   */
  async getState(issueId) {
    let head = await this.storage.get(this.headKey(issueId));

    let revision = Number.isInteger(head?.revision) ? head.revision : 0;

    let state = revision > 0 ? await this.readRevision(issueId, revision) : null;

    // The head moved on while it was read: read it again. A head without
    // its revision is never treated as "no state", which would let a new
    // evaluation overwrite the history.
    if (revision > 0 && !state) {
      head = await this.storage.get(this.headKey(issueId));
      revision = Number.isInteger(head?.revision) ? head.revision : 0;
      state = revision > 0 ? await this.readRevision(issueId, revision) : null;

      if (!state) {
        throw new Error('Governance state is temporarily unavailable.');
      }
    }

    // A write may have stored a newer revision without updating the head.
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await this.readRevision(issueId, revision + 1);

      if (!next) break;

      state = next;
      revision += 1;
    }

    if (state && head?.revision !== revision) {
      await this.storage.set(this.headKey(issueId), { revision, issueId });
    }

    return state;
  }


  /**
   * Stores a new state revision. `state.revision` must be the revision
   * that was read (0 for a new state). Throws GovernanceConflictError when
   * another request stored that revision first.
   *
   * @returns {object} The stored state (with its new revision).
   */
  async saveState(state) {
    requireIssueId(state?.issueId);

    const previous = Number.isInteger(state.revision) ? state.revision : 0;
    const revision = previous + 1;

    const stored = {
      ...state,
      schemaVersion: GOVERNANCE_SCHEMA_VERSION,
      revision
    };

    const record = {
      issueId: state.issueId,
      revision,
      ...encode(stored)
    };

    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > MAX_VALUE_BYTES) {
      throw new Error('Governance state exceeds the storage limit.');
    }

    const key = this.revisionKey(state.issueId, revision);

    try {
      await this.storage.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
    } catch (error) {
      // FAIL_IF_EXISTS rejected the write: someone else stored it first.
      const existing = await this.storage.get(key).catch(() => null);

      if (existing) throw new GovernanceConflictError();

      throw error;
    }

    await this.storage.set(this.headKey(state.issueId), { revision, issueId: state.issueId });

    // Older revisions are superseded. A trailing window is kept so that a
    // slow concurrent writer still collides with an existing revision key
    // instead of re-using a deleted one. Removal is best effort.
    const expired = revision - RETAINED_REVISIONS;

    if (expired > 0) {
      await Promise.resolve(this.storage.delete(this.revisionKey(state.issueId, expired))).catch(() => {});
    }

    return stored;
  }


  async getPolicy(projectId) {
    const record = await this.storage.get(this.policyKey(projectId));

    if (!record) return null;

    if (record.projectId !== projectId) {
      throw new Error('Governance policy scope mismatch.');
    }

    return record;
  }


  async savePolicy(projectId, policy, { accountId, now }) {
    const record = {
      projectId,
      policy,
      updatedAt: now,
      updatedBy: accountId,
      version: ((await this.getPolicy(projectId))?.version || 0) + 1
    };

    await this.storage.set(this.policyKey(projectId), record);

    return record;
  }


  /**
   * Acquires a short-lived lock for creating an obligation's mitigation
   * task. Returns false when another request holds it.
   */
  async acquireTaskLock(issueId, obligationId, accountId) {
    try {
      await this.storage.set(
        this.taskLockKey(issueId, obligationId),
        { accountId, at: new Date().toISOString() },
        { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: TASK_LOCK_TTL_SECONDS, unit: 'SECONDS' } }
      );

      return true;
    } catch (error) {
      const existing = await this.storage.get(this.taskLockKey(issueId, obligationId)).catch(() => null);

      if (existing) return false;

      throw error;
    }
  }

  async releaseTaskLock(issueId, obligationId) {
    await Promise.resolve(this.storage.delete(this.taskLockKey(issueId, obligationId))).catch(() => {});
  }
}
