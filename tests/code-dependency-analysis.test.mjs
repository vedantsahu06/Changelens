import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DependencyAnalysisService
} from '../src/modules/code-intelligence/services/dependency-analysis.service.js';
import {
  SymbolExtractionService
} from '../src/modules/code-intelligence/services/symbol-extraction.service.js';

const extractor = new SymbolExtractionService();
const service = new DependencyAnalysisService();

function analyzeSource(source, path, knownPaths, repositoryId = 'repo-1', commitHash = 'abc1234') {
  const analysis = extractor.extractFile({
    repositoryId,
    commitHash,
    filePath: path,
    source,
    language: 'javascript'
  });
  return { [path]: analysis };
}


test('Classifies local, external, unresolved and dynamic imports explicitly', () => {
  const analyses = analyzeSource(
    `import { helper } from './helper.js';
import index from './folder';
import missing from './missing.js';
import pkg from '@scope/pkg/subpath';
import fs from 'fs';
const legacy = require('legacy-package');
const lazy = import(dynamicName);
const namedLazy = import('./lazy.js');
`,
    'src/index.js'
  );

  const result = service.analyze({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    fileAnalyses: analyses,
    knownPaths: new Set(['src/index.js', 'src/helper.js', 'src/folder/index.js', 'src/lazy.js']),
    maxDepth: 2
  });

  const bySpecifier = new Map(result.dependencies.map(dep => [
    `${dep.evidence.specifier}:${dep.importKind}`,
    dep
  ]));

  assert.equal(bySpecifier.get('./helper.js:IMPORT').resolutionStatus, 'RESOLVED');
  assert.equal(bySpecifier.get('./folder:IMPORT').resolutionStatus, 'RESOLVED');
  assert.equal(bySpecifier.get('./missing.js:IMPORT').resolutionStatus, 'UNRESOLVED');
  assert.equal(bySpecifier.get('./missing.js:IMPORT').targetPath, null);
  assert.equal(bySpecifier.get('@scope/pkg/subpath:IMPORT').resolutionStatus, 'EXTERNAL_PACKAGE');
  assert.equal(bySpecifier.get('@scope/pkg/subpath:IMPORT').packageName, '@scope/pkg');
  assert.equal(bySpecifier.get('fs:IMPORT').resolutionStatus, 'EXTERNAL_PACKAGE');
  assert.equal(bySpecifier.get('legacy-package:REQUIRE').resolutionStatus, 'EXTERNAL_PACKAGE');
  assert.ok(result.dependencies.some(dep => dep.importKind === 'DYNAMIC_IMPORT' && dep.resolutionStatus === 'DYNAMIC_UNKNOWN'));
  assert.ok(result.dependencies.some(dep => dep.importKind === 'DYNAMIC_IMPORT' && dep.resolutionStatus === 'RESOLVED'));

  assert.equal(result.coverage.dependencyGraphComplete, false);
  assert.equal(result.coverage.unresolved, 2);
  assert.equal(result.coverage.externalPackages, 3);
  assert.equal(result.coverage.resolved, 3);
  assert.equal(result.coverage.filesAnalyzed, 1);
  assert.ok(result.dependencies.every(dep => dep.evidence.filePath === 'src/index.js'));
  assert.ok(result.dependencies.every(dep => dep.evidenceId.startsWith('evidence:code:dependency:')));
});


test('Detects local dependency cycles and builds the reverse index', () => {
  const a = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/a.js',
    source: "import { b } from './b.js';\nexport const a = 1;\n",
    language: 'javascript'
  });
  const b = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/b.js',
    source: "import { a } from './a.js';\nexport const b = 1;\n",
    language: 'javascript'
  });

  const result = service.analyze({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    fileAnalyses: { 'src/a.js': a, 'src/b.js': b },
    knownPaths: new Set(['src/a.js', 'src/b.js'])
  });

  assert.equal(result.cycles.length, 1);
  assert.equal(result.cycles[0].length, 2);
  assert.deepEqual(result.cycles[0].files, ['src/a.js', 'src/b.js', 'src/a.js']);
  assert.deepEqual(result.reverseDependencies['src/b.js'], ['src/a.js']);
  assert.deepEqual(result.reverseDependencies['src/a.js'], ['src/b.js']);
  assert.equal(result.coverage.dependencyGraphComplete, true);
});


test('Import specifiers cannot escape the repository root', () => {
  const analyses = analyzeSource(
    `import outside from '../../../../etc/passwd';
export const x = 1;
`,
    'src/nested/deep/file.js'
  );
  const result = service.analyze({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    fileAnalyses: analyses,
    knownPaths: new Set(['etc/passwd'])
  });
  assert.equal(result.dependencies[0].resolutionStatus, 'UNRESOLVED');
  assert.equal(result.dependencies[0].targetPath, null);

  const encoded = analyzeSource(
    `import bad from './%2e%2e/secret.js';
export const x = 1;
`,
    'src/a.js'
  );
  const encodedResult = service.analyze({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    fileAnalyses: encoded,
    knownPaths: new Set(['secret.js'])
  });
  assert.equal(encodedResult.dependencies[0].resolutionStatus, 'UNRESOLVED');
});
