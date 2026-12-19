import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SymbolExtractionService
} from '../src/modules/code-intelligence/services/symbol-extraction.service.js';

const extractor = new SymbolExtractionService();

const SOURCE = `import { helper } from './helper.js';
import defaultThing, { named } from './thing.js';
const required = require('./legacy.cjs');
export const LIMIT = 3;
export function loginHandler(password) {
  return helper(password);
}
export class PaymentService {
  charge() { return 1; }
  static build() { return new PaymentService(); }
  async #privateOp() { return 2; }
}
export default function main() {
  return import('./lazy.js');
}
const localArrow = async () => {
  const dynamic = import(name);
  return dynamic;
};
module.exports = { loginHandler };
`;


test('Extracts functions, classes, methods, constants, imports and exports from JS AST', () => {
  const result = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/payment.js',
    source: SOURCE,
    language: 'javascript'
  });

  assert.equal(result.extractionMethod, 'AST');
  assert.equal(result.parseError, false);
  const names = result.symbols.map(symbol => `${symbol.kind}:${symbol.name}`);
  assert.ok(names.includes('FUNCTION:loginHandler'));
  assert.ok(names.includes('FUNCTION:main'));
  assert.ok(names.includes('FUNCTION:localArrow'));
  assert.ok(names.includes('CLASS:PaymentService'));
  assert.ok(names.includes('METHOD:charge'));
  assert.ok(names.includes('METHOD:build'));
  assert.ok(names.includes('METHOD:#privateOp'));
  assert.ok(names.includes('CONSTANT:LIMIT'));

  const login = result.symbols.find(symbol => symbol.name === 'loginHandler');
  assert.equal(login.exported, true);
  assert.equal(login.apiHandler, false);
  assert.equal(login.startLine, 5);
  assert.equal(login.serviceDeclaration, true);
  assert.equal(result.symbols.find(symbol => symbol.name === 'PaymentService').serviceDeclaration, true);

  const main = result.symbols.find(symbol => symbol.name === 'main');
  assert.equal(main.apiHandler, true);
  assert.equal(main.startLine, 13);

  const imports = result.imports.map(item => `${item.kind}:${item.specifier}`);
  assert.ok(imports.includes('IMPORT:./helper.js'));
  assert.ok(imports.includes('IMPORT:./thing.js'));
  assert.ok(imports.includes('REQUIRE:./legacy.cjs'));
  assert.ok(imports.includes('DYNAMIC_IMPORT:./lazy.js'));
  assert.ok(imports.includes('DYNAMIC_IMPORT:null'));

  assert.ok(result.exports.some(item => item.name === 'loginHandler' && item.local === 'loginHandler'));
  assert.ok(result.exports.some(item => item.name === 'LIMIT'));
  assert.ok(result.exports.some(item => item.name === 'default'));
});


test('Supports TypeScript and JSX syntax without executing source', () => {
  const result = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/View.tsx',
    source: `interface Props { title: string }\nexport const View = (props: Props) => <div>{props.title}</div>;\nexport function load(): Promise<void> { return import('./module'); }\n`,
    language: 'typescript'
  });

  assert.equal(result.parseError, false);
  assert.ok(result.symbols.some(symbol => symbol.name === 'View' && symbol.exported));
  assert.ok(result.symbols.some(symbol => symbol.name === 'load' && symbol.exported));
  assert.equal(result.symbols.some(symbol => symbol.name === 'Props'), false);

  const executable = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/execute.js',
    source: 'globalThis.__codeIntelligenceExecuted = true;\nexport function run() { return 1; }\n',
    language: 'javascript'
  });
  assert.equal(executable.symbols.length, 1);
  assert.equal(globalThis.__codeIntelligenceExecuted, undefined);
});


test('Symbol IDs are stable and parse failures are isolated', () => {
  const args = {
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/payment.js',
    source: SOURCE,
    language: 'javascript'
  };
  const first = extractor.extractFile(args);
  const second = extractor.extractFile(args);
  assert.deepEqual(first.symbols, second.symbols);

  const broken = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/broken.js',
    source: 'export function broken( { return ;',
    language: 'javascript'
  });
  assert.equal(broken.parseError, true);
  assert.equal(broken.errorCode, 'SOURCE_PARSE_FAILED');
  assert.deepEqual(broken.symbols, []);

  const unsupported = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/config.yaml',
    source: 'name: value',
    language: 'yaml'
  });
  assert.equal(unsupported.extractionMethod, 'UNSUPPORTED_LANGUAGE');
  assert.equal(unsupported.unsupportedLanguage, true);

  const empty = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/empty.js',
    source: '   ',
    language: 'javascript'
  });
  assert.equal(empty.extractionMethod, 'NONE');
});


test('Maps changed lines to symbols and stable evidence references', () => {
  const extracted = extractor.extractFile({
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    filePath: 'src/payment.js',
    source: 'export function login() {\n  return 1;\n}\nexport function untouched() {\n  return 2;\n}\n',
    language: 'javascript'
  });

  const mapped = extractor.mapChangedSymbols({
    symbols: extracted.symbols,
    repositoryId: 'repo-1',
    commitHash: 'abc1234',
    fileDiff: {
      newPath: 'src/payment.js',
      oldPath: 'src/payment.js',
      changeType: 'MODIFIED',
      hunks: [{
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 2,
        changes: [
          { type: 'CONTEXT', oldLine: 1, newLine: 1, content: 'export function login() {' },
          { type: 'ADDED', oldLine: null, newLine: 2, content: '  return 1;' }
        ]
      }]
    }
  });

  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].name, 'login');
  assert.equal(mapped[0].changeType, 'MODIFIED');
  assert.deepEqual(mapped[0].changedLineRanges, [{ start: 2, end: 2 }]);
  assert.equal(mapped[0].evidenceIds.length, 2);
  assert.equal(mapped[0].evidenceIds[0].startsWith('evidence:code:file:'), true);
  assert.equal(mapped[0].evidenceIds[1].startsWith('evidence:code:symbol:'), true);
});
