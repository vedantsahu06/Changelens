import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  normalizeRepoPath,
  isExcludedPath,
  isSensitivePath,
  isTestPath,
  isMigrationOrSchemaPath,
  isConfigPath,
  isManifestPath,
  resolveLocalImportCandidate
} from '../src/modules/code-intelligence/utils/path-validation.js';
import {
  redactSecrets,
  containsPotentialSecret
} from '../src/modules/code-intelligence/utils/secret-redaction.js';
import {
  createCodeIntelligenceHandlers
} from '../src/resolvers/code-intelligence.resolver.js';
import {
  setSnapshotCodeAccessChecker
} from '../src/shared/utils/snapshot-code-access.js';
import {
  guardSnapshotCodeAccess
} from '../src/shared/utils/snapshot-code-access.js';
import {
  buildSnapshotWithCode,
  buildCodeContext,
  REPOSITORY_ID
} from './fixtures/code-intelligence.fixture.mjs';


test('Repository path validation rejects traversal, absolute paths, credentials and control characters', () => {
  for (const unsafe of [
    '../secret.js',
    'src/../../secret.js',
    '/etc/passwd',
    '~/.ssh/id_rsa',
    'src\\secret.js',
    'src//secret.js',
    'src/%2e%2e/secret.js',
    'src/%2fsecret.js',
    'src/secret.js\0',
    'src/line\nbreak.js',
    'a'.repeat(1001)
  ]) {
    assert.equal(normalizeRepoPath(unsafe), null, unsafe);
  }

  assert.equal(normalizeRepoPath('src/auth/service.js'), 'src/auth/service.js');
  assert.equal(normalizeRepoPath('src/dir/', { allowDirectory: true }), 'src/dir');
  assert.equal(normalizeRepoPath('src/dir/'), null);

  assert.equal(isSensitivePath('.env'), true);
  assert.equal(isSensitivePath('config/secrets/api.json'), true);
  assert.equal(isSensitivePath('keys/private.pem'), true);
  assert.equal(isSensitivePath('src/auth.js'), false);
  assert.equal(isExcludedPath('node_modules/pkg/index.js'), true);
  assert.equal(isExcludedPath('.git/config'), true);
  assert.equal(isExcludedPath('dist/app.min.js'), true);
  assert.equal(isExcludedPath('src/app.js'), false);

  assert.equal(isTestPath('tests/auth.test.js'), true);
  assert.equal(isTestPath('src/__tests__/auth.js'), true);
  assert.equal(isTestPath('src/auth.js'), false);
  assert.equal(isMigrationOrSchemaPath('migrations/001.sql'), true);
  assert.equal(isConfigPath('config/app.yaml'), true);
  assert.equal(isManifestPath('package.json'), true);
});


test('Local imports cannot resolve files outside the repository', () => {
  const known = new Set(['src/helper.js', 'etc/passwd', 'src/folder/index.js']);
  assert.equal(resolveLocalImportCandidate('src/auth.js', './helper.js', known), 'src/helper.js');
  assert.equal(resolveLocalImportCandidate('src/auth.js', './folder', known), 'src/folder/index.js');
  assert.equal(resolveLocalImportCandidate('src/auth.js', '../../etc/passwd', known), null);
  assert.equal(resolveLocalImportCandidate('src/auth.js', './%2e%2e/helper.js', known), null);
  assert.equal(resolveLocalImportCandidate('src/auth.js', '../helper.js', known), null);
  assert.equal(resolveLocalImportCandidate('src/nested/auth.js', '../helper.js', new Set(['src/helper.js'])), 'src/helper.js');
});


test('Secret redaction removes common credential values and returns only pattern metadata', () => {
  const samples = [
    'password = "supersecret123"',
    'api_key: "abcdefghijklmnop"',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
    'token AKIAIOSFODNN7EXAMPLE',
    'ghp_abcdefghijklmnopqrstuvwx',
    'xoxb-1234567890-abcdef',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'
  ];

  for (const sample of samples) {
    const result = redactSecrets(sample);
    assert.ok(result.redactedCount > 0, sample);
    assert.ok(result.text.includes('[REDACTED]'), sample);
    assert.equal(result.text.includes('supersecret123'), false);
    assert.equal(result.text.includes('AKIAIOSFODNN7EXAMPLE'), false);
    assert.equal(containsPotentialSecret(sample), true);
  }

  const clean = redactSecrets('export function login() { return true; }');
  assert.equal(clean.redactedCount, 0);
  assert.equal(containsPotentialSecret('export function login() { return true; }'), false);
});


test('Resolver handlers trust only invocation context and fail closed on disconnected snapshots', async () => {
  const saved = [];
  const handlers = createCodeIntelligenceHandlers({
    authService: {
      async getConnectionStatus(identity) {
        return {
          provider: 'bitbucket',
          connected: identity.accountId === 'trusted-user',
          reason: identity.accountId === 'trusted-user' ? null : 'DISCONNECTED',
          accountId: identity.accountId,
          cloudId: identity.cloudId
        };
      },
      async disconnect() {
        return { disconnected: true, localAccessDisabled: true };
      }
    },
    associationRepository: {
      async list(issueKey) {
        return [{ issueKey, workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }];
      },
      async save(issueKey, association, options) {
        saved.push({ issueKey, association, options });
        return { ...association, issueKey, createdBy: options.accountId };
      },
      async remove() { return { removed: true }; }
    },
    snapshotRepository: {
      async getLatest(accountId, issueKey) {
        return {
          snapshotId: 'snap-1',
          snapshot: buildSnapshotWithCode()
        };
      }
    },
    logger: { warn() {} }
  });

  const request = {
    payload: { accountId: 'attacker', cloudId: 'attacker-cloud', issueKey: 'OTHER-1' },
    context: {
      accountId: 'trusted-user',
      cloudId: 'cloud-1',
      extension: { issue: { key: 'CL-1' } }
    }
  };

  const connection = await handlers.getBitbucketConnection(request);
  assert.equal(connection.accountId, 'trusted-user');
  assert.equal(connection.cloudId, 'cloud-1');
  assert.equal(connection.connected, true);

  await handlers.saveRepositoryAssociation({
    ...request,
    payload: {
      workspace: 'pay',
      repositorySlug: 'api',
      selectedRef: 'main',
      issueKey: 'OTHER-1'
    }
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].issueKey, 'CL-1');
  assert.equal(saved[0].options.accountId, 'trusted-user');

  const code = await handlers.getCodeIntelligence(request);
  assert.equal(code.success, true);
  assert.ok(code.codeContext);
  assert.equal(code.codeContext.changedFiles.length, 1);

  // A different user in the same snapshot repository is disconnected: code
  // context and Bitbucket graph entities must be stripped.
  const denied = await handlers.getCodeIntelligence({
    ...request,
    context: { ...request.context, accountId: 'other-user' }
  });
  assert.equal(denied.success, true);
  assert.equal(denied.codeContext, null);
  assert.equal(denied.source.status, 'unavailable');
  assert.equal(denied.source.reasonCode, 'DISCONNECTED');

  await assert.rejects(
    () => handlers.getBitbucketConnection({ payload: {}, context: {} }),
    /Authenticated account and cloud context are required/
  );

  const invalid = await handlers.saveRepositoryAssociation({
    ...request,
    payload: { workspace: '../evil', repositorySlug: 'api', selectedRef: 'main' }
  });
  assert.deepEqual(invalid, {
    success: false,
    error: {
      code: 'INVALID_REPOSITORY_ASSOCIATION',
      message: 'Provide a valid Bitbucket workspace, repository slug and branch or commit reference.'
    }
  });
});


test('Snapshot code access hook revalidates stored evidence and fails closed on errors', async () => {
  const snapshot = buildSnapshotWithCode();

  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: false, reasonCode: 'AUTHORIZATION_EXPIRED' }));
    const denied = await guardSnapshotCodeAccess(snapshot, { accountId: 'a', cloudId: 'c' });
    assert.equal(denied.context.codeContext, null);
    assert.equal(denied.sources.bitbucket.status, 'unavailable');

    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));
    const allowed = await guardSnapshotCodeAccess(snapshot, { accountId: 'a', cloudId: 'c' });
    assert.equal(allowed, snapshot);

    setSnapshotCodeAccessChecker(async () => { throw new Error('provider error'); });
    const failed = await guardSnapshotCodeAccess(snapshot, { accountId: 'a', cloudId: 'c' });
    assert.equal(failed.context.codeContext, null);
  } finally {
    setSnapshotCodeAccessChecker(null);
  }

  const noHook = await guardSnapshotCodeAccess(snapshot, {});
  assert.equal(noHook, snapshot);
});


test('Manifest and client enforce least-privilege Bitbucket read-only configuration', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const prompt = readFileSync(new URL('../resources/rovo/prompts/changelens-agent.txt', import.meta.url), 'utf8');

  assert.match(manifest, /key: bitbucket\b/);
  assert.match(manifest, /type: oauth2/);
  // The OAuth consumer key is configured for this app; it must be present
  // and must never be an empty placeholder.
  const clientIdLine = manifest.match(/clientId:\s*([^\s#]+)/);
  assert.ok(clientIdLine);
  assert.notEqual(clientIdLine[1].trim(), '');
  assert.doesNotMatch(manifest, /clientSecret\s*:/i);
  // Every function that calls the Bitbucket provider must declare it.
  for (const key of [
    'resolver',
    'rovo-code-handler',
    'rovo-code-evidence',
    'rovo-context-handler'
  ]) {
    const functionBlock = manifest.match(new RegExp(`- key: ${key}\\n([\\s\\S]*?)(?=\\n\\s*- key:|\\n\\n\\s*[a-z]+:)`));
    assert.ok(functionBlock, key);
    assert.match(functionBlock[1], /providers:\s*\n\s*auth:\s*\n\s*- bitbucket/, key);
  }
  assert.match(manifest, /scopes:\s*\n\s*- repository\s*\n\s*- pullrequest/);
  const providerBlock = manifest.slice(
    manifest.indexOf('providers:'),
    manifest.indexOf('remotes:')
  );
  assert.doesNotMatch(providerBlock, /- (?:write|admin|delete):/i);
  assert.match(manifest, /remote: bitbucket-site\s*\n\s*path: \/site\/oauth2\/authorize/);
  assert.match(manifest, /path: \/site\/oauth2\/access_token/);
  assert.match(manifest, /remote: bitbucket-rest\s*\n\s*path: \/2\.0\/user/);
  assert.match(manifest, /baseUrl: https:\/\/api\.bitbucket\.org/);
  assert.match(manifest, /baseUrl: https:\/\/bitbucket\.org/);
  assert.doesNotMatch(manifest, /fetch:\s*\n\s*backend:\s*\n\s*- ['"]?https?:\/\/\*/);
  assert.match(manifest, /key: analyze-code-intelligence[\s\S]*?actionVerb: GET/);
  assert.match(manifest, /key: get-bitbucket-change-evidence[\s\S]*?actionVerb: GET/);
  assert.match(manifest, /function: rovo-code-evidence/);
  assert.match(manifest, /actions:\s*\n\s*- discover-engineering-context\s*\n\s*- get-bitbucket-change-evidence/);
  assert.match(prompt, /Action: get-bitbucket-change-evidence/);
  assert.match(prompt, /Action: analyze-code-intelligence/);
  assert.match(prompt, /never executes code and never\s+modifies Bitbucket/i);
  assert.match(prompt, /Never ask for Bitbucket passwords,\s+tokens/i);

  const clientSource = readFileSync(
    new URL('../src/modules/code-intelligence/clients/bitbucket.client.js', import.meta.url),
    'utf8'
  );
  assert.match(clientSource, /method: 'GET'/);
  assert.doesNotMatch(clientSource, /method:\s*'(?:POST|PUT|PATCH|DELETE)'/i);
});
