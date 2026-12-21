/**
 * Graph entities/relationships contributed by Bitbucket code context.
 *
 * The graph builder merges these into the existing M0 graph using the same
 * node/edge de-duplication helpers. IDs are stable and derived from
 * repository, commit, path and symbol identifiers - never node labels.
 */

import { createHash } from 'node:crypto';
import { repositoryKey } from '../contracts/code-context.contract.js';


function stableEdgeId(source, target, type, label = type) {
  return JSON.stringify([source, target, type, label]);
}


function hashId(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}


function pullRequestNodeId(pr) {
  if (pr.sourcePullRequestId) return `external:${pr.sourcePullRequestId}`;
  return `external:bitbucket-pr:${pr.workspace}/${pr.repositorySlug}/${pr.pullRequestId}`;
}


export function codeSourceFileNodeId(repositoryId, filePath) {
  return `source-file:${hashId([repositoryId, filePath])}`;
}

export function codeSymbolNodeId(symbolId) {
  return `code-symbol:${symbolId}`;
}

export function buildCodeGraphEntities(codeContext) {
  return new CodeGraphOverlayService().build(codeContext);
}


export class CodeGraphOverlayService {

  build(codeContext) {

    if (!codeContext || !Array.isArray(codeContext.repositories)) {
      return { nodes: [], edges: [] };
    }

    const nodes = new Map();
    const edges = new Map();

    const addNode = (id, type, label, data = {}) => {
      if (!id) return;
      const existing = nodes.get(id);
      nodes.set(id, {
        id,
        type,
        label: existing?.label || label,
        data: { ...(existing?.data || {}), ...data, source: 'bitbucket' },
        sources: [...new Set([...(existing?.sources || []), 'bitbucket'])]
      });
      return id;
    };

    const addEdge = (source, target, type, label, evidence) => {
      if (!source || !target || source === target) return;
      if (!nodes.has(source) || !nodes.has(target)) return;
      const id = stableEdgeId(source, target, type, label);
      if (edges.has(id)) return;
      edges.set(id, {
        id,
        source,
        target,
        type,
        label,
        evidence: [evidence || { source: 'bitbucket', reference: null }]
      });
    };

    const repoNodes = new Map();

    for (const repo of codeContext.repositories) {
      const repoId = repositoryKey(repo);
      const nodeId = `repository:${repoId}`;
      // Different providers/repositories identify a repository by id, UUID
      // or key; file and PR records usually carry `repo.id`. Register all
      // aliases so edges resolve consistently.
      for (const alias of [repoId, repo.id, repo.uuid, repo.sourceRepositoryId]) {
        if (alias) repoNodes.set(alias, nodeId);
      }
      addNode(nodeId, 'REPOSITORY', repo.fullName || repo.name || `${repo.workspace}/${repo.repositorySlug}`, {
        uuid: repo.uuid || null,
        workspace: repo.workspace || null,
        slug: repo.repositorySlug || repo.slug || null,
        isPrivate: repo.isPrivate ?? null,
        defaultBranch: repo.mainBranch || null
      });
    }

    const prNodes = new Map();

    for (const pr of codeContext.pullRequests || []) {
      const repoId = pr.repositoryId || repositoryKey(pr);
      const prNode = addNode(
        pullRequestNodeId(pr),
        'PULL_REQUEST',
        pr.title || `PR #${pr.pullRequestId || pr.id}`,
        {
          pullRequestId: pr.pullRequestId || pr.id,
          state: pr.state || pr.status || null,
          repositoryId: repoId,
          sourceCommit: pr.sourceCommit || null,
          destinationCommit: pr.destinationCommit || null,
          provider: 'bitbucket',
          url: pr.url || null
        }
      );
      prNodes.set(pr.id || `${repoId}:${pr.pullRequestId}`, prNode);

      const repoNode = repoNodes.get(repoId);
      if (repoNode) {
        addEdge(prNode, repoNode, 'PART_OF_REPOSITORY', 'Part of repository', {
          source: 'bitbucket',
          reference: pr.id || null
        });
      }
    }

    for (const file of codeContext.changedFiles || []) {
      const repoId = file.repositoryId;
      const fileNode = addNode(
        `source-file:${hashId([repoId, file.path])}`,
        'SOURCE_FILE',
        file.path,
        {
          path: file.path,
          changeType: file.changeType,
          additions: file.additions,
          deletions: file.deletions,
          language: file.language,
          commitHash: file.commitHash,
          repositoryId: repoId,
          testFile: Boolean(file.testFile)
        }
      );

      const repoNode = repoNodes.get(repoId);
      if (repoNode) {
        addEdge(repoNode, fileNode, 'CONTAINS_FILE', 'Contains file', {
          source: 'bitbucket',
          reference: `${repoId}:${file.path}`
        });
      }

      const prNode = file.pullRequestId
        ? prNodes.get(file.pullRequestId)
        : [...prNodes.values()][0];

      if (prNode) {
        const relationByChange = {
          ADDED: ['INTRODUCES_FILE', 'Introduces file'],
          DELETED: ['DELETES_FILE', 'Deletes file'],
          RENAMED: ['RENAMES_FILE', 'Renames file'],
          COPIED: ['RENAMES_FILE', 'Copies file']
        };
        const [type, label] = relationByChange[file.changeType] || ['MODIFIES_FILE', 'Modifies file'];
        addEdge(prNode, fileNode, type, label, {
          source: 'bitbucket',
          reference: file.path
        });
      }
    }

    // Imported/related source files (for example a module imported by a
    // changed file) are context file nodes so resolved imports and their
    // symbols can be represented without dangling edges.
    for (const sourceFile of codeContext.sourceFiles || []) {
      if (!sourceFile?.path || !sourceFile?.repositoryId) continue;
      const nodeId = `source-file:${hashId([sourceFile.repositoryId, sourceFile.path])}`;
      if (nodes.has(nodeId)) continue;

      addNode(nodeId, 'SOURCE_FILE', sourceFile.path, {
        path: sourceFile.path,
        changeType: 'CONTEXT',
        additions: 0,
        deletions: 0,
        language: sourceFile.language || null,
        commitHash: sourceFile.commitHash || null,
        repositoryId: sourceFile.repositoryId,
        testFile: Boolean(sourceFile.testFile),
        contextFile: true
      });

      const repoNode = repoNodes.get(sourceFile.repositoryId);
      if (repoNode) {
        addEdge(repoNode, nodeId, 'CONTAINS_FILE', 'Contains file', {
          source: 'bitbucket',
          reference: `${sourceFile.repositoryId}:${sourceFile.path}`
        });
      }
    }

    for (const symbol of codeContext.symbols || []) {
      const fileNode = `source-file:${hashId([symbol.repositoryId, symbol.filePath])}`;
      if (!nodes.has(fileNode)) continue;

      const symbolNode = addNode(
        `code-symbol:${symbol.id}`,
        'CODE_SYMBOL',
        `${symbol.name}${symbol.kind === 'METHOD' ? '()' : symbol.kind === 'FUNCTION' ? '()' : ''}`,
        {
          symbolId: symbol.id,
          name: symbol.name,
          kind: symbol.kind,
          startLine: symbol.startLine,
          endLine: symbol.endLine,
          exported: Boolean(symbol.exported),
          language: symbol.language,
          commitHash: symbol.commitHash,
          repositoryId: symbol.repositoryId,
          filePath: symbol.filePath
        }
      );
      addEdge(fileNode, symbolNode, 'CONTAINS_SYMBOL', 'Contains symbol', {
        source: 'bitbucket',
        reference: symbol.id
      });
    }

    for (const file of codeContext.changedFiles || []) {
      const fileNode = `source-file:${hashId([file.repositoryId, file.path])}`;
      for (const changedSymbol of (codeContext.changedSymbols || []).filter(item =>
        item.filePath === file.path && item.repositoryId === file.repositoryId
      )) {
        const symbolNode = `code-symbol:${changedSymbol.symbolId}`;
        if (nodes.has(symbolNode)) {
          addEdge(fileNode, symbolNode, 'MODIFIES_SYMBOL', 'Modifies symbol', {
            source: 'bitbucket',
            reference: changedSymbol.symbolId
          });
        }
      }
    }

    for (const dependency of codeContext.dependencies || []) {
      if (dependency.resolutionStatus !== 'RESOLVED' || !dependency.sourcePath || !dependency.targetPath) continue;
      const sourceNode = `source-file:${hashId([dependency.repositoryId, dependency.sourcePath])}`;
      const targetNode = `source-file:${hashId([dependency.repositoryId, dependency.targetPath])}`;
      if (!nodes.has(sourceNode) || !nodes.has(targetNode)) continue;
      addEdge(sourceNode, targetNode, 'IMPORTS', 'Imports', {
        source: 'bitbucket',
        reference: `${dependency.sourcePath}:${dependency.evidence?.line || ''}`
      });
    }

    return {
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values())
    };
  }
}
