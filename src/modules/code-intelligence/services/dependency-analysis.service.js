/**
 * Source-level dependency extraction and bounded local dependency graph.
 *
 * Analysis is static and deterministic. No repository source is executed.
 * Relative imports are resolved against collected/known files and standard
 * JS/TS extensions/index files. Bare imports are recorded as external
 * packages. Unresolved and dynamic imports are explicit statuses, not
 * silently invented edges.
 */

import { createHash } from 'node:crypto';

import {
  createFileId,
  dependencyEvidenceId
} from '../contracts/code-context.contract.js';
import {
  localImportCandidates,
  resolveLocalImportCandidate
} from '../utils/path-validation.js';


function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 18);
}


export class DependencyAnalysisService {

  analyze({
    repositoryId,
    commitHash,
    fileAnalyses = {},
    knownPaths = [],
    maxDepth = 2
  }) {

    const dependencies = [];
    const knownPathSet = new Set(knownPaths || []);

    for (const [sourcePath, analysis] of Object.entries(fileAnalyses || {})) {
      if (!analysis || !Array.isArray(analysis.imports)) continue;

      for (const item of analysis.imports) {
        const specifier = item?.specifier;
        const isRelative = typeof specifier === 'string' && specifier.startsWith('.');

        let resolutionStatus;
        let targetPath = null;
        let packageName = null;

        if (isRelative) {
          targetPath = resolveLocalImportCandidate(sourcePath, specifier, knownPathSet);
          resolutionStatus = targetPath ? 'RESOLVED' : 'UNRESOLVED';
        } else if (typeof specifier === 'string' && specifier.trim()) {
          resolutionStatus = 'EXTERNAL_PACKAGE';
          packageName = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
        } else {
          resolutionStatus = 'DYNAMIC_UNKNOWN';
        }

        const sourceFileId = createFileId(repositoryId, commitHash, sourcePath);
        const targetFileId = targetPath
          ? createFileId(repositoryId, commitHash, targetPath)
          : null;

        const dependency = {
          id: `dependency:${hash([
            sourceFileId,
            targetFileId || packageName || 'dynamic',
            item.kind,
            item.line
          ])}`,
          repositoryId: repositoryId || null,
          commitHash: commitHash || null,
          sourcePath,
          sourceFileId,
          targetPath,
          targetFileId,
          target: targetPath || packageName || specifier || null,
          packageName,
          type: 'IMPORTS',
          importKind: item.kind || 'IMPORT',
          resolutionStatus,
          depth: 1,
          maxDepth,
          evidence: {
            filePath: sourcePath,
            line: item.line || null,
            commitHash: commitHash || null,
            specifier: specifier || null
          }
        };

        dependency.evidenceId = dependencyEvidenceId(dependency);
        dependencies.push(dependency);
      }
    }

    const cycles = this.detectCycles(dependencies);
    const reverseDependencies = this.reverseIndex(dependencies);

    const unresolved = dependencies.filter(dep =>
      dep.resolutionStatus === 'UNRESOLVED' || dep.resolutionStatus === 'DYNAMIC_UNKNOWN'
    );

    return {
      dependencies,
      cycles,
      reverseDependencies,
      coverage: {
        filesAnalyzed: Object.keys(fileAnalyses || {}).length,
        dependencies: dependencies.length,
        resolved: dependencies.filter(dep => dep.resolutionStatus === 'RESOLVED').length,
        externalPackages: dependencies.filter(dep => dep.resolutionStatus === 'EXTERNAL_PACKAGE').length,
        unresolved: unresolved.length,
        dependencyGraphComplete: unresolved.length === 0
      }
    };
  }


  detectCycles(dependencies = []) {

    const adjacency = new Map();

    for (const dependency of dependencies) {
      if (dependency.resolutionStatus !== 'RESOLVED' || !dependency.sourcePath || !dependency.targetPath) {
        continue;
      }
      if (!adjacency.has(dependency.sourcePath)) adjacency.set(dependency.sourcePath, []);
      adjacency.get(dependency.sourcePath).push({
        target: dependency.targetPath,
        dependencyId: dependency.id
      });
    }

    const cycles = [];
    const seenCycles = new Set();
    const state = new Map();
    const stack = [];

    function visit(node) {
      state.set(node, 1);
      stack.push(node);

      for (const edge of adjacency.get(node) || []) {
        if (!adjacency.has(edge.target) && state.get(edge.target) === undefined) {
          // It may still be a node in another edge's source; traversal is
          // safe either way because we only read adjacency.
        }
        if (state.get(edge.target) === 1) {
          const startIndex = stack.lastIndexOf(edge.target);
          if (startIndex >= 0) {
            const cycle = [...stack.slice(startIndex), edge.target];
            const key = cycle.slice(0, -1).slice().sort().join('|');
            if (!seenCycles.has(key)) {
              seenCycles.add(key);
              cycles.push({
                id: `cycle:${hash(cycle.slice(0, -1))}`,
                files: cycle,
                length: cycle.length - 1
              });
            }
          }
        } else if (!state.get(edge.target)) {
          visit(edge.target);
        }
      }

      stack.pop();
      state.set(node, 2);
    }

    const nodes = new Set([
      ...adjacency.keys(),
      ...dependencies
        .filter(dep => dep.resolutionStatus === 'RESOLVED' && dep.targetPath)
        .map(dep => dep.targetPath)
    ]);

    for (const node of [...nodes].sort()) {
      if (!state.get(node)) visit(node);
    }

    return cycles;
  }


  reverseIndex(dependencies = []) {
    const index = {};
    for (const dependency of dependencies) {
      if (dependency.resolutionStatus !== 'RESOLVED' || !dependency.targetPath) continue;
      if (!index[dependency.targetPath]) index[dependency.targetPath] = [];
      index[dependency.targetPath].push(dependency.sourcePath);
    }
    return index;
  }
}


export { localImportCandidates };
