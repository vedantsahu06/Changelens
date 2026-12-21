/**
 * Normalizes M0 code context into M1's code-impact contract.
 * Jira dependency impact and code dependency impact stay distinct.
 */

import {
  codeSourceFileNodeId,
  codeSymbolNodeId
} from './graph-overlay.service.js';
import {
  fileEvidenceId,
  symbolEvidenceId
} from '../contracts/code-context.contract.js';


export function buildCodeImpact(snapshotOrCodeContext) {

  const hasSnapshotShape =
    snapshotOrCodeContext &&
    typeof snapshotOrCodeContext === 'object' &&
    Object.prototype.hasOwnProperty.call(snapshotOrCodeContext, 'context');

  const codeContext = hasSnapshotShape
    ? snapshotOrCodeContext.context?.codeContext
    : snapshotOrCodeContext;

  if (
    !codeContext ||
    typeof codeContext !== 'object' ||
    codeContext.provider !== 'bitbucket' ||
    !Array.isArray(codeContext.changedFiles)
  ) {
    return null;
  }

  const changedFiles = Array.isArray(codeContext.changedFiles) ? codeContext.changedFiles : [];
  const changedPaths = new Set(changedFiles.map(file => file.path));
  const dependencies = Array.isArray(codeContext.dependencies) ? codeContext.dependencies : [];
  const changedSymbols = Array.isArray(codeContext.changedSymbols) ? codeContext.changedSymbols : [];
  const symbols = Array.isArray(codeContext.symbols) ? codeContext.symbols : [];
  const findings = Array.isArray(codeContext.findings) ? codeContext.findings : [];

  const directDependencies = dependencies
    .filter(dep =>
      changedPaths.has(dep.sourcePath) &&
      ['RESOLVED', 'EXTERNAL_PACKAGE'].includes(dep.resolutionStatus)
    )
    .slice(0, 50)
    .map(dep => ({
      sourcePath: dep.sourcePath,
      targetPath: dep.targetPath,
      target: dep.target,
      packageName: dep.packageName,
      type: dep.type,
      resolutionStatus: dep.resolutionStatus,
      evidenceId: dep.evidenceId || null
    }));

  const observedReverseDependencies = dependencies
    .filter(dep =>
      dep.resolutionStatus === 'RESOLVED' &&
      changedPaths.has(dep.targetPath) &&
      !changedPaths.has(dep.sourcePath)
    )
    .slice(0, 50)
    .map(dep => ({
      sourcePath: dep.sourcePath,
      targetPath: dep.targetPath,
      type: dep.type,
      resolutionStatus: dep.resolutionStatus,
      evidenceId: dep.evidenceId || null
    }));

  const impactedInterfaces = changedSymbols
    .filter(symbol => symbol.exported || symbol.apiHandler || /route|controller|api/i.test(symbol.filePath || ''))
    .slice(0, 50)
    .map(symbol => ({
      symbolId: symbol.symbolId,
      name: symbol.name,
      kind: symbol.kind,
      filePath: symbol.filePath,
      changeType: symbol.changeType,
      changedLineRanges: symbol.changedLineRanges || [],
      graphNodeId: codeSymbolNodeId(symbol.symbolId),
      evidenceIds: symbol.evidenceIds || []
    }));

  const potentialImpacts = [
    ...findings.map(finding => ({
      kind: 'code-finding',
      category: finding.category,
      severity: finding.severity,
      confidence: finding.confidence,
      title: finding.title,
      filePath: finding.filePath || null,
      evidenceIds: finding.evidenceIds || []
    })),
    ...observedReverseDependencies.map(dep => ({
      kind: 'observed-reverse-dependency',
      title: `${dep.sourcePath} imports changed file ${dep.targetPath}`,
      filePath: dep.sourcePath,
      relationship: 'POTENTIAL',
      evidenceIds: dep.evidenceId ? [dep.evidenceId] : []
    }))
  ].slice(0, 60);

  const files = changedFiles.slice(0, 100).map(file => ({
    path: file.path,
    repositoryId: file.repositoryId,
    commitHash: file.commitHash,
    changeType: file.changeType,
    additions: file.additions,
    deletions: file.deletions,
    language: file.language,
    testFile: Boolean(file.testFile),
    truncated: Boolean(file.truncated),
    graphNodeId: codeSourceFileNodeId(file.repositoryId, file.path),
    evidenceId: fileEvidenceId(file.repositoryId, file.commitHash, file.path)
  }));

  const symbolsSummary = changedSymbols.slice(0, 100).map(symbol => ({
    symbolId: symbol.symbolId,
    name: symbol.name,
    kind: symbol.kind,
    filePath: symbol.filePath,
    changeType: symbol.changeType,
    exported: Boolean(symbol.exported),
    changedLineRanges: symbol.changedLineRanges || []
  }));

  const limitations = [];
  if (codeContext.coverage?.dependencyGraphComplete === false) {
    limitations.push({
      code: 'CODE_DEPENDENCY_GRAPH_INCOMPLETE',
      message: 'The local dependency graph is incomplete; unresolved or dynamic imports were not resolved.',
      affects: ['codeImpact']
    });
  }
  if (codeContext.coverage?.truncated) {
    limitations.push({
      code: 'CODE_CONTEXT_TRUNCATED',
      message: 'Code context collection reached configured limits; some code evidence is partial.',
      affects: ['codeImpact']
    });
  }
  if (codeContext.status === 'partial') {
    limitations.push({
      code: 'CODE_CONTEXT_PARTIAL',
      message: 'Bitbucket code context is partial; review code limitations in Evidence.',
      affects: ['codeImpact']
    });
  }

  return {
    status: codeContext.status || 'collected',
    provider: codeContext.provider || 'bitbucket',
    changedFiles: files,
    changedSymbols: symbolsSummary,
    directDependencies,
    observedReverseDependencies,
    impactedInterfaces,
    potentialImpacts,
    coverage: {
      ...(codeContext.coverage || {}),
      reverseDependencyCoverage: 'OBSERVED_IN_COLLECTED_SUBGRAPH_ONLY'
    },
    limitations,
    graphNodeIds: [
      ...new Set([
        ...files.map(file => file.graphNodeId),
        ...impactedInterfaces.map(item => item.graphNodeId)
      ])
    ],
    evidenceIds: [
      ...new Set([
        ...files.map(file => file.evidenceId),
        ...symbols.filter(symbol => changedPaths.has(symbol.filePath)).map(symbol => symbolEvidenceId(symbol))
      ])
    ]
  };
}
