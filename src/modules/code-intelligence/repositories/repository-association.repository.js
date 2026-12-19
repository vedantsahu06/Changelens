/**
 * KVS repository for user-configured issue -> Bitbucket repository
 * associations. Only repository coordinates and commit-reference selections
 * are stored; no credentials, tokens or source content.
 */

import { createHash } from 'node:crypto';

import { normalizeUserRepositoryAssociation } from '../services/repository-resolution.service.js';


const MAX_ASSOCIATIONS_PER_ISSUE = 5;

function scopeKey(issueKey) {
  return createHash('sha256')
    .update(JSON.stringify(['code-intelligence', 'repository-association', issueKey]))
    .digest('hex');
}


export class RepositoryAssociationRepository {

  constructor({ storage, now = () => Date.now() } = {}) {
    if (!storage) throw new Error('Repository association storage is required.');
    this.storage = storage;
    this.now = now;
  }

  key(issueKey) {
    return `code-intelligence:associations:${scopeKey(issueKey)}`;
  }

  async list(issueKey) {
    if (typeof issueKey !== 'string' || !issueKey.trim()) return [];
    const record = await this.storage.get(this.key(issueKey.trim().toUpperCase()));
    if (!record || !Array.isArray(record.associations)) return [];
    return record.associations;
  }

  async save(issueKey, input, { accountId = null } = {}) {
    const normalizedIssue = String(issueKey || '').trim().toUpperCase();
    const association = normalizeUserRepositoryAssociation({
      ...input,
      issueKey: normalizedIssue
    });
    if (!association) {
      throw new Error('INVALID_REPOSITORY_ASSOCIATION');
    }

    const current = await this.list(normalizedIssue);
    const nowIso = new Date(this.now()).toISOString();
    const record = {
      ...association,
      createdBy: accountId,
      createdAt: nowIso
    };

    const key = `${association.workspace.toLowerCase()}/${association.repositorySlug.toLowerCase()}`;
    const next = current.filter(item =>
      `${String(item.workspace).toLowerCase()}/${String(item.repositorySlug).toLowerCase()}` !== key
    );
    next.unshift(record);

    await this.storage.set(this.key(normalizedIssue), {
      issueKey: normalizedIssue,
      associations: next.slice(0, MAX_ASSOCIATIONS_PER_ISSUE),
      updatedAt: nowIso
    });

    return record;
  }

  async remove(issueKey, { workspace, repositorySlug }) {
    const normalizedIssue = String(issueKey || '').trim().toUpperCase();
    const current = await this.list(normalizedIssue);
    const target = `${String(workspace || '').toLowerCase()}/${String(repositorySlug || '').toLowerCase()}`;
    const next = current.filter(item =>
      `${String(item.workspace).toLowerCase()}/${String(item.repositorySlug).toLowerCase()}` !== target
    );
    await this.storage.set(this.key(normalizedIssue), {
      issueKey: normalizedIssue,
      associations: next,
      updatedAt: new Date(this.now()).toISOString()
    });
    return { removed: next.length !== current.length };
  }
}
