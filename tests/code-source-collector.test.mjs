import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SourceCollectorService
} from '../src/modules/code-intelligence/services/source-collector.service.js';
import {
  SymbolExtractionService
} from '../src/modules/code-intelligence/services/symbol-extraction.service.js';
import {
  fakeClient,
  COMMIT,
  REPOSITORY_ID
} from './fixtures/code-intelligence.fixture.mjs';


const REPOSITORIES = new Map([[
  REPOSITORY_ID,
  { id: REPOSITORY_ID, workspace: 'pay', repositorySlug: 'api' }
]]);

function changedFile(path, overrides = {}) {
  return {
    path,
    repositoryId: REPOSITORY_ID,
    commitHash: COMMIT,
    changeType: 'MODIFIED',
    ...overrides
  };
}

function collector(limits = {}) {
  return new SourceCollectorService({
    symbolExtractor: new SymbolExtractionService(),
    limits
  });
}


test('Collects changed files, existing related tests and bounded local imports', async () => {
  const client = fakeClient();
  const result = await collector().collectPullRequestSources({
    client,
    repositoriesById: REPOSITORIES,
    changedFiles: [
      changedFile('src/auth.js'),
      changedFile('.env'),
      changedFile('node_modules/pkg/index.js'),
      changedFile('src/deleted.js', { changeType: 'DELETED' }),
      changedFile('src/logo.png', { changeType: 'BINARY' }),
      changedFile('README.md')
    ],
    maxDepth: 2,
    maxFiles: 10,
    maxTotalBytes: 100000,
    maxFileBytes: 10000
  });

  const paths = result.files.map(file => file.path).sort();
  assert.deepEqual(paths, [
    'src/auth.js',
    'src/helper.js',
    'tests/auth.test.js'
  ]);

  const origins = Object.fromEntries(result.files.map(file => [file.path, file.origin]));
  assert.equal(origins['src/auth.js'], 'CHANGED');
  assert.equal(origins['tests/auth.test.js'], 'EXISTING_TEST');
  assert.equal(origins['src/helper.js'], 'IMPORTED_MODULE');

  const authAnalysis = result.analyses.get(`${REPOSITORY_ID}|src/auth.js`);
  assert.ok(authAnalysis.symbols.some(symbol => symbol.name === 'loginHandler'));
  const helperAnalysis = result.analyses.get(`${REPOSITORY_ID}|src/helper.js`);
  assert.ok(helperAnalysis.symbols.some(symbol => symbol.name === 'helper'));

  const skippedReasons = result.skipped.map(item => item.status).sort();
  assert.ok(skippedReasons.includes('EXCLUDED_OR_SENSITIVE_PATH'));
  assert.ok(skippedReasons.includes('DELETED_FILE'));
  assert.ok(skippedReasons.includes('BINARY_FILE'));
  assert.ok(skippedReasons.includes('UNSUPPORTED_FILE_TYPE'));
  assert.equal(result.terminalError, null);
  assert.equal(result.truncated, false);
});


test('Existing repository collection follows local imports for manual associations', async () => {
  const client = fakeClient({
    files: {
      'src/index.js': "import { idempotency } from './utils/idempotency';\nexport const run = () => idempotency();\n",
      'src/utils/idempotency.js': "export const idempotency = () => true;\n"
    },
    directory: () => ([
      { type: 'commit_file', path: 'src/index.js', size: 80 }
    ])
  });

  const result = await collector().collectExistingRepositorySources({
    client,
    repository: { id: REPOSITORY_ID, workspace: 'pay', repositorySlug: 'api' },
    commitHash: COMMIT,
    issueTerms: ['payment', 'idempotency'],
    maxFiles: 16,
    maxFileBytes: 10000,
    maxDepth: 2,
    maxTotalBytes: 100000
  });

  const paths = result.files.map(file => file.path).sort();
  assert.deepEqual(paths, ['src/index.js', 'src/utils/idempotency.js']);
  assert.equal(result.files.find(file => file.path === 'src/utils/idempotency.js').origin, 'IMPORTED_MODULE');
  assert.equal(result.terminalError, null);
  assert.equal(result.truncated, false);
  assert.ok(result.candidateMatches.some(match => match.path === 'src/index.js'));
});


test('Source retrieval honors file, byte and depth budgets', async () => {
  const client = fakeClient();
  const service = collector({ maxFileBytes: 60, maxTotalSourceBytes: 80 });

  const limitedFiles = await service.collectPullRequestSources({
    client,
    repositoriesById: REPOSITORIES,
    changedFiles: [changedFile('src/auth.js'), changedFile('src/helper.js')],
    maxDepth: 0,
    maxFiles: 1,
    maxTotalBytes: 100000,
    maxFileBytes: 1000
  });
  assert.equal(limitedFiles.files.length, 1);
  assert.equal(limitedFiles.truncated, true);

  const byteLimited = await service.collectPullRequestSources({
    client,
    repositoriesById: REPOSITORIES,
    changedFiles: [changedFile('src/auth.js')],
    maxDepth: 0,
    maxFiles: 5,
    maxTotalBytes: 60,
    maxFileBytes: 1000
  });
  assert.equal(byteLimited.files.length, 0);
  assert.equal(byteLimited.truncated, true);
  assert.ok(byteLimited.skipped.some(item => item.status === 'SOURCE_BYTE_LIMIT'));

  // The max file size is passed to the client and oversized files are skipped.
  const oversizedClient = fakeClient();
  oversizedClient.getRepositoryFile = async () => {
    const error = new Error('too large');
    error.code = 'RESPONSE_TOO_LARGE';
    throw error;
  };
  const oversize = await service.collectPullRequestSources({
    client: oversizedClient,
    repositoriesById: REPOSITORIES,
    changedFiles: [changedFile('src/auth.js')],
    maxDepth: 0
  });
  assert.ok(oversize.skipped.some(item => item.status === 'RESPONSE_TOO_LARGE'));
});


test('Terminal provider failures stop source collection without throwing', async () => {
  const client = fakeClient();
  client.getRepositoryFile = async () => {
    const error = new Error('denied');
    error.code = 'REPOSITORY_ACCESS_DENIED';
    throw error;
  };
  const result = await collector().collectPullRequestSources({
    client,
    repositoriesById: REPOSITORIES,
    changedFiles: [changedFile('src/auth.js')],
    maxDepth: 0
  });

  assert.equal(result.terminalError?.code, 'REPOSITORY_ACCESS_DENIED');
  assert.equal(result.files.length, 0);
});


test('Existing repository inspection is bounded, ranked and skips unsafe paths', async () => {
  const files = {
    'src/payment-retry.js': 'export const retryLimit = 3;\n',
    'README.md': '# docs',
    '.env': 'SECRET=abc',
    'node_modules/pkg/a.js': 'x'
  };
  const client = fakeClient({
    files,
    directory: directoryPath => {
      if (directoryPath === 'src') {
        return [
          { type: 'commit_file', path: 'src/payment-retry.js', size: 30 },
          { type: 'commit_file', path: '../escape.js', size: 10 }
        ];
      }
      return [
        { type: 'commit_directory', path: 'src' },
        { type: 'commit_directory', path: 'node_modules' },
        { type: 'commit_file', path: 'README.md', size: 10 },
        { type: 'commit_file', path: '.env', size: 10 }
      ];
    }
  });

  const result = await collector().collectExistingRepositorySources({
    client,
    repository: REPOSITORIES.get(REPOSITORY_ID),
    commitHash: COMMIT,
    issueTerms: ['payment', 'retry'],
    maxFiles: 5,
    maxFileBytes: 10000
  });

  assert.deepEqual(result.files.map(file => file.path), ['src/payment-retry.js']);
  assert.equal(result.candidateMatches.length, 1);
  assert.equal(result.candidateMatches[0].relevance > 0, true);
  assert.equal(result.files.some(file => file.path === '.env'), false);
});


test('Repository tree failure is reported as a warning or terminal error', async () => {
  const client = fakeClient();
  client.listRepositoryDirectory = async () => {
    throw Object.assign(new Error('nope'), { code: 'RESOURCE_NOT_FOUND' });
  };
  const partial = await collector().collectExistingRepositorySources({
    client,
    repository: REPOSITORIES.get(REPOSITORY_ID),
    commitHash: COMMIT,
    issueTerms: ['payment'],
    maxFiles: 2,
    maxFileBytes: 1000
  });
  assert.equal(partial.files.length, 0);
  assert.ok(partial.warnings.some(warning => warning.code === 'REPOSITORY_TREE_PARTIAL'));

  client.listRepositoryDirectory = async () => {
    throw Object.assign(new Error('denied'), { code: 'REPOSITORY_ACCESS_DENIED' });
  };
  const terminal = await collector().collectExistingRepositorySources({
    client,
    repository: REPOSITORIES.get(REPOSITORY_ID),
    commitHash: COMMIT,
    issueTerms: ['payment'],
    maxFiles: 2,
    maxFileBytes: 1000
  });
  assert.equal(terminal.terminalError?.code, 'REPOSITORY_ACCESS_DENIED');
  assert.equal(terminal.truncated, true);
});
