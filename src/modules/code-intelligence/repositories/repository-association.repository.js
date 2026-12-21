/**
 * KVS repository for user-configured issue -> Bitbucket repository
 * associations. Only repository coordinates and commit-reference selections
 * are stored; no credentials, tokens or source content.
 *
 * Associations are scoped by Jira issue AND the acting user's Atlassian
 * account + cloud tenant. This prevents one engineer (or another customer
 * site) from reading or removing another user's repository selection.
 */

import { createHash } from 'node:crypto';

import { normalizeUserRepositoryAssociation } from '../services/repository-resolution.service.js';


const MAX_ASSOCIATIONS_PER_ISSUE = 5;

function normalizeOwner(owner) {
  const accountId = typeof owner?.accountId === 'string' ? owner.accountId.trim() : '';
  const cloudId = typeof owner?.cloudId === 'string' ? owner.cloudId.trim() : '';
  if (!accountId || !cloudId) return null;
  return { accountId, cloudId };
}

function scopeKey(issueKey, owner) {
  return createHash('sha256')
    .update(JSON.stringify([
      'code-intelligence',
      'repository-association',
      issueKey,
      owner.accountId,
      owner.cloudId
    ]))
    .digest('hex');
}


export class RepositoryAssociationRepository {

  constructor({ storage, now = () => Date.now() } = {}) {
    if (!storage) throw new Error('Repository association storage is required.');
    this.storage = storage;
    this.now = now;
  }

  key(issueKey, owner) {
    const normalizedIssue = String(issueKey || '').trim().toUpperCase();
    const normalizedOwner = normalizeOwner(owner);
    if (!normalizedIssue || !normalizedOwner) {
      throw new Error('REPOSITORY_ASSOCIATION_CONTEXT_REQUIRED');
    }
    return `code-intelligence:associations:${scopeKey(normalizedIssue, normalizedOwner)}`;
  }

  async list(issueKey, owner) {
    if (typeof issueKey !== 'string' || !issueKey.trim()) return [];
    const normalizedOwner = normalizeOwner(owner);
    // Fail closed: never read an unscoped/legacy association that could
    // belong to another user or tenant.
    if (!normalizedOwner) return [];
    const record = await this.storage.get(this.key(issueKey.trim().toUpperCase(), normalizedOwner));
    if (!record || !Array.isArray(record.associations)) return [];
    return record.associations;
  }

  async save(issueKey, input, owner = {}) {
    const normalizedIssue = String(issueKey || '').trim().toUpperCase();
    const normalizedOwner = normalizeOwner(owner);
    if (!normalizedOwner) {
      throw new Error('REPOSITORY_ASSOCIATION_CONTEXT_REQUIRED');
    }

    const association = normalizeUserRepositoryAssociation({
      ...input,
      issueKey: normalizedIssue
    });
    if (!association) {
      throw new Error('INVALID_REPOSITORY_ASSOCIATION');
    }

    const current = await this.list(normalizedIssue, normalizedOwner);
    const nowIso = new Date(this.now()).toISOString();
    const record = {
      ...association,
      createdBy: normalizedOwner.accountId,
      createdAt: nowIso
    };

    const key = `${association.workspace.toLowerCase()}/${association.repositorySlug.toLowerCase()}`;
    const next = current.filter(item =>
      `${String(item.workspace).toLowerCase()}/${String(item.repositorySlug).toLowerCase()}` !== key
    );
    next.unshift(record);

    await this.storage.set(this.key(normalizedIssue, normalizedOwner), {
      issueKey: normalizedIssue,
      associations: next.slice(0, MAX_ASSOCIATIONS_PER_ISSUE),
      updatedAt: nowIso
    });

    return record;
  }

  async remove(issueKey, { workspace, repositorySlug } = {}, owner = {}) {
    const normalizedIssue = String(issueKey || '').trim().toUpperCase();
    const normalizedOwner = normalizeOwner(owner);
    if (!normalizedOwner) {
      throw new Error('REPOSITORY_ASSOCIATION_CONTEXT_REQUIRED');
    }
    const current = await this.list(normalizedIssue, normalizedOwner);
    const target = `${String(workspace || '').toLowerCase()}/${String(repositorySlug || '').toLowerCase()}`;
    const next = current.filter(item =>
      `${String(item.workspace).toLowerCase()}/${String(item.repositorySlug).toLowerCase()}` !== target
    );
    await this.storage.set(this.key(normalizedIssue, normalizedOwner), {
      issueKey: normalizedIssue,
      associations: next,
      updatedAt: new Date(this.now()).toISOString()
    });
    return { removed: next.length !== current.length };
  }
}
