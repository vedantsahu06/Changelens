import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createEmptyCodeContext,
  validateCodeContext,
  normalizeCodeContext,
  redactCodeContext,
  createFileId,
  fileEvidenceId,
  symbolEvidenceId,
  dependencyEvidenceId
} from '../src/modules/code-intelligence/contracts/code-context.contract.js';
import {
  sanitizeSnapshotForCodeAccess,
  stripCodeIntelligenceFromSnapshot
} from '../src/modules/code-intelligence/utils/snapshot-sanitizer.js';
import {
  buildSnapshotWithCode,
  buildCodeContext
} from './fixtures/code-intelligence.fixture.mjs';


test('Empty and valid code contexts satisfy the optional contract', () => {
  const empty = createEmptyCodeContext({ retrievedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(empty.schemaVersion, '1.0.0');
  assert.equal(empty.provider, 'bitbucket');
  assert.equal(validateCodeContext(empty).valid, true);
  assert.equal(validateCodeContext(null).skipped, true);

  const context = buildCodeContext();
  assert.equal(validateCodeContext(context).valid, true);

  const invalid = {
    ...context,
    schemaVersion: '9.9.9',
    provider: 'github',
    findings: 'not-an-array',
    coverage: null
  };
  const validation = validateCodeContext(invalid);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some(error => /schema version/i.test(error)));
  assert.ok(validation.errors.some(error => /provider/i.test(error)));
  assert.ok(validation.errors.some(error => /findings/.test(error)));
  assert.ok(validation.errors.some(error => /coverage/.test(error)));
});


test('Stable file, evidence and symbol identifiers derive from immutable coordinates', () => {
  assert.equal(createFileId('repo', 'abc', 'src/a.js'), createFileId('repo', 'abc', 'src/a.js'));
  assert.notEqual(createFileId('repo', 'abc', 'src/a.js'), createFileId('repo', 'def', 'src/a.js'));
  assert.notEqual(createFileId('repo-a', 'abc', 'src/a.js'), createFileId('repo-b', 'abc', 'src/a.js'));

  assert.match(fileEvidenceId('repo', 'abc', 'src/a.js'), /^evidence:code:file:[0-9a-f]{16}$/);
  assert.match(symbolEvidenceId({ repositoryId: 'r', commitHash: 'c', filePath: 'a', id: 's' }), /^evidence:code:symbol:/);
  assert.match(dependencyEvidenceId({
    sourceFileId: 's',
    targetFileId: 't',
    type: 'IMPORTS',
    evidence: { line: 1 }
  }), /^evidence:code:dependency:/);
});


test('Normalization removes raw source fields and redacts credentials in stored metadata', () => {
  const context = buildCodeContext();
  context.changedFiles[0].rawContent = 'RAW SOURCE MUST NOT BE STORED';
  context.changedFiles[0].fileContent = 'RAW SOURCE MUST NOT BE STORED';
  context.changedFiles[0].hunks[0].changes[0].content = 'const api_key = "abcdefghijklmnop";';
  context.findings[0].description = 'Bearer abcdefghijklmnopqrstuvwxyz123456 found';

  const normalized = normalizeCodeContext(context);
  const serialized = JSON.stringify(normalized);

  assert.equal(serialized.includes('RAW SOURCE MUST NOT BE STORED'), false);
  assert.equal(serialized.includes('abcdefghijklmnopqrstuvwxyz123456'), false);
  assert.equal(serialized.includes('abcdefghijklmnop'), false);
  assert.match(serialized, /\[REDACTED\]/);
  assert.ok(normalized.changedFiles[0].hunks[0].changes[0].content.includes('[REDACTED]'));
  assert.equal(validateCodeContext(normalized).valid, true);
});


test('Recursive redaction preserves arrays and safe fields', () => {
  const redacted = redactCodeContext({
    path: 'src/auth.js',
    description: 'password = "supersecret123"',
    nested: [{ token: 'ghp_abcdefghijklmnopqrstuvwx' }]
  });
  assert.equal(redacted.path, 'src/auth.js');
  assert.doesNotMatch(JSON.stringify(redacted), /supersecret123|ghp_abcdefghijklmnopqrstuvwx/);
});


test('Disconnected snapshots hide code context and Bitbucket graph entities without mutation', () => {
  const snapshot = buildSnapshotWithCode();
  const original = JSON.stringify(snapshot);
  assert.ok(snapshot.graph.nodes.some(node => node.sources?.includes('bitbucket')));

  const allowed = sanitizeSnapshotForCodeAccess(snapshot, { allowed: true });
  assert.equal(allowed, snapshot);

  const stripped = stripCodeIntelligenceFromSnapshot(snapshot, {
    reasonCode: 'DISCONNECTED'
  });
  assert.equal(stripped.context.codeContext, null);
  assert.equal(stripped.sources.bitbucket.status, 'unavailable');
  assert.equal(stripped.sources.bitbucket.reasonCode, 'DISCONNECTED');
  assert.equal(stripped.graph.nodes.some(node => node.sources?.includes('bitbucket')), false);
  assert.equal(stripped.graph.edges.some(edge => edge.evidence?.some(item => item.source === 'bitbucket')), false);
  assert.equal(stripped.graph.statistics.nodeCount, stripped.graph.nodes.length);
  assert.equal(stripped.graph.statistics.edgeCount, stripped.graph.edges.length);
  assert.ok(stripped.warnings.some(warning => warning.code === 'CODE_ACCESS_REVALIDATION_REQUIRED'));
  assert.equal(JSON.stringify(snapshot), original);
});
