/**
 * Deterministic JavaScript/TypeScript symbol and import extraction.
 *
 * Uses @babel/parser only - repository source is parsed to an AST and never
 * executed, evaluated or sent to an external service. Parse failures are
 * isolated and reported as metadata so M0 can continue with partial evidence.
 */

import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';

import { fileEvidenceId, symbolEvidenceId } from '../contracts/code-context.contract.js';
import { languageForPath } from '../utils/path-validation.js';


const HANDLER_NAME = /^(?:handler|handle[A-Z]\w*|get|post|put|patch|delete|options|head|route|main)$/;
const SERVICE_NAME = /(?:Service|Controller|Repository|Client|Handler)$/;


function lineOf(node, fallback = 1) {
  return node?.loc?.start?.line ?? fallback;
}


function endLineOf(node, fallback = 1) {
  return node?.loc?.end?.line ?? fallback;
}


function identifierName(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'PrivateName') return node.id?.name ? `#${node.id.name}` : null;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'NumericLiteral') return String(node.value);
  return null;
}


function stableSymbolId(parts) {
  return createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 20);
}


function isExportedParent(parent) {
  return parent?.type === 'ExportNamedDeclaration' ||
    parent?.type === 'ExportDefaultDeclaration';
}


function walk(node, parent, visit) {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
  visit(node, parent);

  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'tokens', 'comments'].includes(key)) {
      continue;
    }

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && typeof child.type === 'string') {
          walk(child, node, visit);
        }
      }
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walk(value, node, visit);
    }
  }
}


function parserPlugins(language, filePath) {
  const plugins = [
    'classProperties',
    'classPrivateProperties',
    'classPrivateMethods',
    'decorators-legacy',
    'dynamicImport',
    'topLevelAwait',
    'optionalChaining',
    'nullishCoalescingOperator',
    'objectRestSpread'
  ];

  if (language === 'typescript' || /\.(?:ts|tsx)$/i.test(filePath || '')) {
    plugins.push('typescript');
  }

  if (/\.(?:jsx|tsx)$/i.test(filePath || '')) {
    plugins.push('jsx');
  }

  return plugins;
}


export class SymbolExtractionService {

  extractFile({
    repositoryId,
    commitHash,
    filePath,
    source,
    language = languageForPath(filePath)
  }) {

    const base = {
      repositoryId: repositoryId || null,
      commitHash: commitHash || null,
      filePath,
      language,
      extractionMethod: 'AST',
      symbols: [],
      imports: [],
      exports: [],
      parseError: false,
      errorCode: null
    };

    if (typeof source !== 'string' || !source.trim()) {
      return { ...base, extractionMethod: 'NONE' };
    }

    // Only JS/TS has first-class AST support. Other configured files are
    // intentionally reported as unsupported rather than heuristically
    // claimed as fully understood.
    if (!['javascript', 'typescript'].includes(language)) {
      return {
        ...base,
        extractionMethod: 'UNSUPPORTED_LANGUAGE',
        unsupportedLanguage: true
      };
    }

    let ast;
    try {
      ast = parse(source, {
        sourceType: 'unambiguous',
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        errorRecovery: true,
        plugins: parserPlugins(language, filePath),
        sourceFilename: filePath
      });
    } catch (error) {
      return {
        ...base,
        parsingFailed: true,
        parseError: true,
        errorCode: 'SOURCE_PARSE_FAILED'
      };
    }

    if (Array.isArray(ast.errors) && ast.errors.length > 0) {
      // Babel errorRecovery can still produce a partial AST. Mark the result
      // as partial so callers do not overstate confidence.
      base.parseError = true;
      base.errorCode = 'SOURCE_PARSE_PARTIAL';
    }

    const symbols = [];
    const imports = [];
    const exports = [];
    const seenSymbolKeys = new Set();

    const addSymbol = (name, kind, node, { exported = false, startLine, endLine } = {}) => {
      if (!name || typeof name !== 'string') return null;
      const lineStart = startLine ?? lineOf(node);
      const lineEnd = endLine ?? endLineOf(node, lineStart);
      const id = `symbol:${stableSymbolId([
        repositoryId || '',
        commitHash || '',
        filePath || '',
        kind,
        name,
        lineStart,
        lineEnd
      ])}`;
      const key = `${kind}:${name}:${lineStart}`;
      if (seenSymbolKeys.has(key)) return id;
      seenSymbolKeys.add(key);

      symbols.push({
        id,
        repositoryId: repositoryId || null,
        commitHash: commitHash || null,
        filePath,
        name,
        kind,
        startLine: lineStart,
        endLine: lineEnd,
        exported: Boolean(exported),
        extractionMethod: 'AST',
        language,
        apiHandler: Boolean(
          HANDLER_NAME.test(name) ||
          (exported && /(?:route|api|handler|endpoint)/i.test(filePath || ''))
        ),
        serviceDeclaration: SERVICE_NAME.test(name)
      });
      return id;
    };

    const addImport = (kind, specifier, node, extra = {}) => {
      imports.push({
        kind,
        specifier: specifier ?? null,
        dynamic: Boolean(extra.dynamic),
        line: lineOf(node),
        ...(extra.imported ? { imported: extra.imported } : {}),
        ...(extra.local ? { local: extra.local } : {})
      });
    };

    walk(ast.program || ast, null, (node, parent) => {

      if (node.type === 'ImportDeclaration') {
        const sourceValue = node.source?.value;
        for (const specifier of node.specifiers || []) {
          addImport('IMPORT', sourceValue, node, {
            imported: identifierName(specifier.imported) || identifierName(specifier.local) || null,
            local: identifierName(specifier.local) || null
          });
        }
        if ((node.specifiers || []).length === 0) {
          addImport('IMPORT', sourceValue, node);
        }
        return;
      }

      if (node.type === 'ExportNamedDeclaration') {
        if (node.declaration) {
          const declaration = node.declaration;
          const names = [];
          if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
            const name = identifierName(declaration.id);
            if (name) names.push(name);
          } else if (declaration.type === 'VariableDeclaration') {
            for (const declarator of declaration.declarations || []) {
              const name = identifierName(declarator.id);
              if (name) names.push(name);
            }
          }
          for (const name of names) {
            exports.push({
              name,
              local: name,
              source: null,
              line: lineOf(node)
            });
          }
        }
        for (const specifier of node.specifiers || []) {
          exports.push({
            name: identifierName(specifier.exported),
            local: identifierName(specifier.local),
            source: node.source?.value || null,
            line: lineOf(node)
          });
        }
        return;
      }

      if (node.type === 'ExportDefaultDeclaration') {
        const declaration = node.declaration;
        const name = identifierName(declaration?.id) ||
          identifierName(declaration) ||
          'default';
        exports.push({
          name: 'default',
          local: name,
          source: null,
          line: lineOf(node)
        });
        return;
      }

      if (node.type === 'ExportAllDeclaration') {
        exports.push({
          name: '*',
          local: null,
          source: node.source?.value || null,
          line: lineOf(node)
        });
        return;
      }

      if (node.type === 'FunctionDeclaration') {
        const name = identifierName(node.id);
        addSymbol(name, 'FUNCTION', node, { exported: isExportedParent(parent) });
        return;
      }

      if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
        const name = identifierName(node.id);
        if (name) addSymbol(name, 'CLASS', node, { exported: isExportedParent(parent) });
        return;
      }

      if (node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod') {
        const name = identifierName(node.key);
        if (name) addSymbol(name, 'METHOD', node, { exported: false });
        return;
      }

      if (node.type === 'VariableDeclaration') {
        for (const declarator of node.declarations || []) {
          const name = identifierName(declarator.id);
          if (!name) continue;
          const initializer = declarator.init;
          const kind = ['ArrowFunctionExpression', 'FunctionExpression'].includes(initializer?.type)
            ? 'FUNCTION'
            : node.kind === 'const'
              ? 'CONSTANT'
              : 'VARIABLE';
          addSymbol(name, kind, declarator, {
            exported: isExportedParent(parent),
            startLine: lineOf(declarator),
            endLine: endLineOf(declarator, endLineOf(node))
          });
        }
        return;
      }

      if (node.type === 'CallExpression') {
        const callee = node.callee;
        const argument = node.arguments?.[0];

        if (callee?.type === 'Identifier' && callee.name === 'require') {
          const specifier = argument?.type === 'StringLiteral' ? argument.value : null;
          addImport('REQUIRE', specifier, node, { dynamic: !specifier });
          return;
        }

        if (callee?.type === 'Import') {
          const specifier = argument?.type === 'StringLiteral' ? argument.value : null;
          addImport('DYNAMIC_IMPORT', specifier, node, { dynamic: !specifier });
        }
      }
    });

    return {
      ...base,
      symbols,
      imports,
      exports,
      partial: base.parseError
    };
  }


  mapChangedSymbols({ symbols = [], fileDiff, repositoryId, commitHash }) {

    const result = [];

    for (const symbol of symbols) {
      if (!symbol || symbol.filePath !== fileDiff?.newPath && symbol.filePath !== fileDiff?.oldPath) {
        continue;
      }

      const changedLines = new Set();
      let touched = false;

      for (const hunk of fileDiff.hunks || []) {

        const newStart = hunk.newStart;
        const newEnd = hunk.newStart + Math.max(0, hunk.newCount - 1);
        const oldStart = hunk.oldStart;
        const oldEnd = hunk.oldStart + Math.max(0, hunk.oldCount - 1);

        const overlaps =
          (hunk.newCount > 0 && symbol.startLine <= newEnd && symbol.endLine >= newStart) ||
          (hunk.oldCount > 0 && symbol.startLine <= oldEnd + 1 && symbol.endLine >= oldStart - 1);

        if (!overlaps) continue;

        touched = true;

        for (const change of hunk.changes || []) {
          if (change.type === 'ADDED' && change.newLine != null) {
            changedLines.add(change.newLine);
          } else if (change.type === 'DELETED' && change.oldLine != null) {
            // Map a removed line to the corresponding destination hunk
            // position without confusing old and new line numbering.
            const offset = change.oldLine - hunk.oldStart;
            const mapped = Math.min(
              hunk.newStart + Math.max(0, hunk.newCount - 1),
              Math.max(hunk.newStart, hunk.newStart + offset)
            );
            changedLines.add(mapped);
          }
        }
      }

      if (!touched) continue;

      let lines = [...changedLines].sort((a, b) => a - b);
      if (lines.length === 0) {
        lines = [symbol.startLine];
      }

      const ranges = [];
      let start = lines[0];
      let end = lines[0];
      for (const line of lines.slice(1)) {
        if (line <= end + 1) {
          end = line;
        } else {
          ranges.push({ start, end });
          start = line;
          end = line;
        }
      }
      ranges.push({ start, end });

      result.push({
        symbolId: symbol.id,
        repositoryId: repositoryId || symbol.repositoryId,
        commitHash: commitHash || symbol.commitHash,
        filePath: symbol.filePath,
        name: symbol.name,
        kind: symbol.kind,
        exported: Boolean(symbol.exported),
        apiHandler: Boolean(symbol.apiHandler),
        changeType: fileDiff.changeType === 'ADDED' ? 'ADDED' : 'MODIFIED',
        changedLineRanges: ranges,
        evidenceIds: [
          fileEvidenceId(
            repositoryId || symbol.repositoryId,
            commitHash || symbol.commitHash,
            fileDiff.newPath || fileDiff.oldPath || symbol.filePath
          ),
          symbolEvidenceId(symbol)
        ]
      });
    }

    return result;
  }
}
