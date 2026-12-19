import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CodeRiskService
} from '../src/modules/code-intelligence/services/code-risk.service.js';
import {
  buildCodeContext,
  COMMIT,
  REPOSITORY_ID
} from './fixtures/code-intelligence.fixture.mjs';


const service = new CodeRiskService();

function file(path, lines, overrides = {}) {
  return {
    id: `file:${path}`,
    repositoryId: REPOSITORY_ID,
    commitHash: COMMIT,
    pullRequestId: 'pr-1',
    path,
    oldPath: path,
    changeType: 'MODIFIED',
    additions: lines.length,
    deletions: 0,
    binary: false,
    language: path.endsWith('.js') ? 'javascript' : path.endsWith('.sql') ? 'sql' : 'json',
    testFile: false,
    hunks: [{
      oldStart: 1,
      oldCount: 0,
      newStart: 1,
      newCount: lines.length,
      section: null,
      changes: lines.map((content, index) => ({
        type: 'ADDED',
        oldLine: null,
        newLine: index + 1,
        content
      }))
    }],
    truncated: false,
    ...overrides
  };
}

function analyze({ changedFiles, sourceFiles = [], analyses = {}, symbols = [], changedSymbols = [], dependencies = [], cycles = [] }) {
  return service.analyze({
    repositoryId: REPOSITORY_ID,
    commitHash: COMMIT,
    changedFiles,
    sourceFiles,
    analyses,
    symbols,
    changedSymbols,
    dependencies,
    cycles
  });
}


test('Every deterministic code-risk rule can be triggered with evidence and limitations', () => {
  const changedFiles = [
    file('src/api/routes.js', ['export function handler() {}']),
    file('migrations/001_create.sql', ['CREATE TABLE payments (id INT);']),
    file('package.json', ['{"dependency": "new"}']),
    file('src/auth/security.js', ['authenticate(user);']),
    file('src/payments/retry-policy.js', ['const attempts = retryLimit;']),
    file('src/payments/transaction.js', ['beginTransaction();']),
    file('src/errors/handler.js', ['try { run(); } catch (error) { throw error; }']),
    file('config/app.json', ['{"feature": true}']),
    file('src/config/db.js', ['const password = "supersecret123";'])
  ];

  const sourceFiles = changedFiles.map(item => ({
    path: item.path,
    repositoryId: REPOSITORY_ID,
    commitHash: COMMIT,
    language: item.language,
    content: item.hunks[0].changes.map(change => change.content).join('\n'),
    testFile: false
  }));

  const dependencies = [{
    id: 'dependency:a-b',
    sourcePath: 'src/a.js',
    targetPath: 'src/b.js',
    resolutionStatus: 'RESOLVED',
    type: 'IMPORTS',
    evidence: { line: 1 }
  }, {
    id: 'dependency:b-a',
    sourcePath: 'src/b.js',
    targetPath: 'src/a.js',
    resolutionStatus: 'RESOLVED',
    type: 'IMPORTS',
    evidence: { line: 1 }
  }];

  const changedSymbols = [
    {
      symbolId: 'symbol:handler',
      name: 'handler',
      kind: 'FUNCTION',
      filePath: 'src/api/routes.js',
      exported: true,
      apiHandler: true,
      changeType: 'MODIFIED',
      evidenceIds: ['evidence:code:file:api']
    },
    {
      symbolId: 'symbol:login',
      name: 'loginHandler',
      kind: 'FUNCTION',
      filePath: 'src/auth/security.js',
      exported: false,
      apiHandler: false,
      changeType: 'MODIFIED',
      evidenceIds: ['evidence:code:file:auth']
    },
    {
      symbolId: 'symbol:retry',
      name: 'retryPayment',
      kind: 'FUNCTION',
      filePath: 'src/payments/retry-policy.js',
      exported: false,
      apiHandler: false,
      changeType: 'MODIFIED',
      evidenceIds: ['evidence:code:file:retry']
    },
    {
      symbolId: 'symbol:tx',
      name: 'commitTransaction',
      kind: 'FUNCTION',
      filePath: 'src/payments/transaction.js',
      exported: false,
      apiHandler: false,
      changeType: 'MODIFIED',
      evidenceIds: ['evidence:code:file:tx']
    }
  ];

  const findings = analyze({
    changedFiles,
    sourceFiles,
    analyses: {},
    changedSymbols,
    dependencies,
    cycles: [{ id: 'cycle:1', files: ['src/a.js', 'src/b.js', 'src/a.js'], length: 2 }]
  });

  const rules = new Set(findings.map(finding => finding.category));
  for (const expected of [
    'PUBLIC_API_CHANGED',
    'DATABASE_SCHEMA_CHANGED',
    'DEPENDENCY_CHANGED',
    'AUTHENTICATION_CODE_CHANGED',
    'RETRY_POLICY_CHANGED',
    'TRANSACTION_LOGIC_CHANGED',
    'ERROR_HANDLING_CHANGED',
    'POTENTIAL_CIRCULAR_DEPENDENCY',
    'CONFIGURATION_CHANGED',
    'SECRET_EXPOSURE_DETECTED',
    'TEST_COVERAGE_UNVERIFIED'
  ]) {
    assert.ok(rules.has(expected), expected);
  }

  for (const finding of findings) {
    assert.ok(finding.id && finding.title && finding.description);
    assert.ok(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'].includes(finding.severity));
    assert.ok(['HIGH', 'MEDIUM', 'LOW'].includes(finding.confidence));
    assert.ok(Array.isArray(finding.limitations) && finding.limitations.length > 0);
    assert.equal(finding.basis, 'deterministic-code-analysis');
  }

  const secretFinding = findings.find(finding => finding.category === 'SECRET_EXPOSURE_DETECTED');
  assert.equal(secretFinding.severity, 'CRITICAL');
  assert.doesNotMatch(JSON.stringify(findings), /supersecret123/);
  const schemaFinding = findings.find(finding => finding.category === 'DATABASE_SCHEMA_CHANGED');
  assert.equal(schemaFinding.confidence, 'HIGH');
});


test('Test coverage is not claimed missing when a related test is observed or source is unavailable', () => {
  const production = file('src/payments/retry-policy.js', ['const attempts = retryLimit;']);

  const withTest = analyze({
    changedFiles: [production],
    sourceFiles: [
      { path: 'src/payments/retry-policy.js', testFile: false, content: '' },
      { path: 'tests/retry-policy.test.js', testFile: true, content: '' }
    ],
    analyses: {}
  });
  assert.equal(withTest.some(finding => finding.category === 'TEST_COVERAGE_UNVERIFIED'), false);

  const uncollected = analyze({
    changedFiles: [production],
    sourceFiles: [
      { path: 'tests/other.test.js', testFile: true, content: '' }
    ]
  });
  assert.equal(uncollected.some(finding => finding.category === 'TEST_COVERAGE_UNVERIFIED'), false);

  const noTests = analyze({
    changedFiles: [production],
    sourceFiles: [
      { path: 'src/payments/retry-policy.js', testFile: false, content: '' }
    ]
  });
  const coverageFinding = noTests.find(finding => finding.category === 'TEST_COVERAGE_UNVERIFIED');
  assert.ok(coverageFinding);
  assert.equal(coverageFinding.confidence, 'LOW');
  assert.match(coverageFinding.description, /not proof/i);
});


test('Findings are bounded, deduplicated and deterministic', () => {
  const changedFiles = Array.from({ length: 15 }, (_, index) =>
    file(`src/auth/file-${index}.js`, ['authenticate(user);'])
  );
  const first = analyze({ changedFiles });
  const second = analyze({ changedFiles });
  assert.deepEqual(first.map(finding => finding.id), second.map(finding => finding.id));
  assert.equal(new Set(first.map(finding => finding.id)).size, first.length);
  assert.ok(first.length <= 40);

  const fixtureFindings = buildCodeContext().findings;
  assert.equal(fixtureFindings.length, 2);
});
