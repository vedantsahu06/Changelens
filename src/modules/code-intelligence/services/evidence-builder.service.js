/**
 * Builds minimal, redacted evidence records for code intelligence.
 * Evidence references stable repository/commit/file/symbol/dependency IDs
 * without copying complete source files or unrestricted diffs.
 */

import {
  dependencyEvidenceId,
  fileEvidenceId,
  symbolEvidenceId
} from '../contracts/code-context.contract.js';
import { redactSecrets } from '../utils/secret-redaction.js';


function redactText(value) {
  return redactSecrets(String(value ?? '')).text;
}


export class EvidenceBuilderService {

  build({
    repositories = [],
    pullRequests = [],
    changedFiles = [],
    symbols = [],
    dependencies = [],
    changedSymbols = [],
    findings = [],
    historicalChanges = []
  }) {

    const evidence = new Map();

    const add = item => {
      if (!item?.id || evidence.has(item.id)) return item?.id;
      evidence.set(item.id, {
        ...item,
        description: redactText(item.description || ''),
        redacted: true
      });
      return item.id;
    };

    const repoById = new Map(repositories.map(repo => [repo.id, repo]));

    for (const repo of repositories) {
      add({
        id: `evidence:code:repository:${repo.id}`,
        source: 'bitbucket',
        kind: 'repository',
        reference: repo.fullName || `${repo.workspace}/${repo.repositorySlug}`,
        repositoryId: repo.id,
        commitHash: repo.defaultCommitHash || null,
        description: `Repository ${repo.fullName || `${repo.workspace}/${repo.repositorySlug}`}${repo.isPrivate ? ' (private)' : ''}`
      });
    }

    for (const pr of pullRequests) {
      add({
        id: `evidence:code:pull-request:${pr.id}`,
        source: 'bitbucket',
        kind: 'pull-request',
        reference: `${pr.repositoryId || ''}#${pr.pullRequestId || pr.id}`,
        repositoryId: pr.repositoryId || null,
        commitHash: pr.sourceCommit || null,
        description: `Pull request #${pr.pullRequestId || pr.id}: ${pr.title || 'Untitled'} (${pr.state || pr.status || 'unknown'})`
      });
    }

    for (const file of changedFiles) {
      add({
        id: fileEvidenceId(file.repositoryId, file.commitHash, file.path),
        source: 'bitbucket',
        kind: 'changed-file',
        reference: `${file.repositoryId}:${file.commitHash}:${file.path}`,
        repositoryId: file.repositoryId,
        commitHash: file.commitHash,
        filePath: file.path,
        changeType: file.changeType,
        additions: file.additions,
        deletions: file.deletions,
        description: `${file.changeType} ${file.path} (+${file.additions || 0}/-${file.deletions || 0})`
      });
    }

    for (const symbol of symbols) {
      add({
        id: symbolEvidenceId(symbol),
        source: 'bitbucket',
        kind: 'code-symbol',
        reference: `${symbol.repositoryId}:${symbol.commitHash}:${symbol.filePath}:${symbol.name}`,
        repositoryId: symbol.repositoryId,
        commitHash: symbol.commitHash,
        filePath: symbol.filePath,
        symbolId: symbol.id,
        symbolKind: symbol.kind,
        lineStart: symbol.startLine,
        lineEnd: symbol.endLine,
        description: `${symbol.kind} ${symbol.name} in ${symbol.filePath}:${symbol.startLine}-${symbol.endLine}`
      });
    }

    for (const dependency of dependencies) {
      add({
        id: dependencyEvidenceId(dependency),
        source: 'bitbucket',
        kind: 'code-dependency',
        reference: `${dependency.sourcePath || dependency.sourceFileId} -> ${dependency.targetPath || dependency.target || dependency.packageName}`,
        repositoryId: dependency.repositoryId || repoById.get(dependency.repositoryId)?.id || null,
        commitHash: dependency.commitHash || null,
        filePath: dependency.sourcePath || null,
        line: dependency.evidence?.line || null,
        description: `${dependency.type} ${dependency.resolutionStatus} from ${dependency.sourcePath || dependency.sourceFileId} to ${dependency.targetPath || dependency.target || dependency.packageName}`
      });
    }

    for (const change of historicalChanges) {
      add({
        id: `evidence:code:historical:${change.id}`,
        source: 'bitbucket',
        kind: 'historical-code',
        reference: change.issueKey || change.id,
        repositoryId: change.repositoryId || null,
        commitHash: change.commitHash || null,
        description: `Historical implementation ${change.issueKey || change.pullRequestId || ''} (${change.effectiveness || 'UNKNOWN_EFFECTIVENESS'})`
      });
    }

    // Ensure every finding has at least one evidence record referencing it,
    // even if its referenced file was skipped by a budget.
    for (const finding of findings) {
      add({
        id: `evidence:code:finding:${finding.id}`,
        source: 'bitbucket',
        kind: 'code-finding',
        reference: finding.id,
        repositoryId: finding.repositoryId || null,
        commitHash: finding.commitHash || null,
        filePath: finding.filePath || null,
        description: `${finding.category}: ${finding.title}`
      });
    }

    // Keep changedSymbols addressable for M4/M5 consumers without storing
    // duplicate full symbol objects.
    for (const changed of changedSymbols) {
      if (!changed?.symbolId) continue;
      add({
        id: `evidence:code:changed-symbol:${changed.symbolId}`,
        source: 'bitbucket',
        kind: 'changed-symbol',
        reference: changed.symbolId,
        symbolId: changed.symbolId,
        repositoryId: changed.repositoryId || null,
        commitHash: changed.commitHash || null,
        filePath: changed.filePath || null,
        description: `${changed.changeType} symbol ${changed.name || changed.symbolId}`
      });
    }

    return Array.from(evidence.values());
  }
}
