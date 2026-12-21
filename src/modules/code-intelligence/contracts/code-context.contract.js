/**
 * Unified code context contract for Bitbucket Code Intelligence.
 *
 * This is an optional M0 snapshot extension. Older snapshots without
 * `context.codeContext` remain valid. Raw source files and credentials are
 * never part of this contract; only repository/commit identity, bounded
 * metadata, symbols, dependency edges, redacted findings and evidence
 * references are stored.
 */

import { createHash } from 'node:crypto';

import { CODE_CONTEXT_SCHEMA_VERSION } from '../config/code-intelligence.config.js';
import { redactSecrets } from '../utils/secret-redaction.js';


function stableHash(value, length = 16) {
  return createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex')
    .slice(0, length);
}


export function repositoryKey(repository) {
  return String(
    repository?.sourceRepositoryId ||
    repository?.uuid ||
    repository?.id ||
    `${repository?.workspace || 'unknown'}/${repository?.repositorySlug || repository?.slug || 'unknown'}`
  );
}


export function createFileId(repositoryId, commitHash, filePath) {
  return `file:${stableHash([repositoryId, commitHash, filePath])}`;
}


export function fileEvidenceId(repositoryId, commitHash, filePath) {
  return `evidence:code:file:${stableHash([repositoryId, commitHash, filePath])}`;
}


export function symbolEvidenceId(symbol) {
  return `evidence:code:symbol:${stableHash([
    symbol.repositoryId,
    symbol.commitHash,
    symbol.filePath,
    symbol.id
  ])}`;
}


export function dependencyEvidenceId(dependency) {
  return `evidence:code:dependency:${stableHash([
    dependency.sourceFileId,
    dependency.targetFileId || dependency.target,
    dependency.type,
    dependency.evidence?.line
  ])}`;
}


export function createEmptyCodeContext({ retrievedAt = new Date().toISOString() } = {}) {
  return {
    schemaVersion: CODE_CONTEXT_SCHEMA_VERSION,
    provider: 'bitbucket',
    status: 'not-collected',
    repositories: [],
    pullRequests: [],
    commits: [],
    changedFiles: [],
    sourceFiles: [],
    symbols: [],
    changedSymbols: [],
    dependencies: [],
    historicalChanges: [],
    findings: [],
    evidence: [],
    coverage: {
      repositoriesDiscovered: 0,
      repositoriesAuthorized: 0,
      filesDiscovered: 0,
      filesAnalyzed: 0,
      filesSkipped: 0,
      symbolsExtracted: 0,
      dependenciesResolved: 0,
      apiRequests: 0,
      sourceBytesRetrieved: 0,
      dependencyGraphComplete: false,
      truncated: false
    },
    warnings: [],
    retrievedAt
  };
}


export function validateCodeContext(codeContext) {

  const errors = [];

  if (!codeContext || typeof codeContext !== 'object') {
    return { valid: true, errors, skipped: true };
  }

  if (codeContext.schemaVersion !== CODE_CONTEXT_SCHEMA_VERSION) {
    errors.push('Unsupported code context schema version');
  }

  if (codeContext.provider !== 'bitbucket') {
    errors.push('Unsupported code context provider');
  }

  for (const key of [
    'repositories',
    'pullRequests',
    'commits',
    'changedFiles',
    'symbols',
    'dependencies',
    'historicalChanges',
    'findings',
    'evidence',
    'warnings'
  ]) {
    if (!Array.isArray(codeContext[key])) {
      errors.push(`codeContext.${key} must be an array`);
    }
  }

  if (!codeContext.coverage || typeof codeContext.coverage !== 'object') {
    errors.push('codeContext.coverage is required');
  }

  return { valid: errors.length === 0, errors };
}


/**
 * Recursively redacts credential patterns from string fields in code
 * context metadata before storage/return. Arrays and plain objects are copied.
 */
export function redactCodeContext(codeContext) {
  if (typeof codeContext === 'string') return redactSecrets(codeContext).text;
  if (Array.isArray(codeContext)) return codeContext.map(redactCodeContext);
  if (!codeContext || typeof codeContext !== 'object') return codeContext;

  const result = {};
  for (const [key, value] of Object.entries(codeContext)) {
    // Full source-file content is never part of stored code-context
    // metadata. Bounded, already-redacted diff hunk lines live under a
    // changed file's hunks and are kept for the evidence viewer.
    if (key === 'rawContent' || key === 'fileContent') continue;
    result[key] = redactCodeContext(value);
  }
  return result;
}


export function normalizeCodeContext(codeContext) {
  const empty = createEmptyCodeContext({ retrievedAt: codeContext?.retrievedAt });
  const normalized = {
    ...empty,
    ...codeContext,
    coverage: { ...empty.coverage, ...(codeContext?.coverage || {}) },
    warnings: Array.isArray(codeContext?.warnings) ? codeContext.warnings : [],
    retrievedAt: codeContext?.retrievedAt || empty.retrievedAt
  };
  return redactCodeContext(normalized);
}
