/**
 * Bounded source-code retrieval for changed files and their local imports.
 *
 * The collector never clones a repository or walks it recursively without a
 * cap. It retrieves immutable commit snapshots of selected files, skips
 * excluded/sensitive/binary/large files, respects request/source budgets and
 * records explicit coverage warnings. Retrieved source is held in memory for
 * AST analysis only and is not written into the snapshot contract.
 */

import { mapWithConcurrency } from '../../context-discovery/utils/concurrency.js';
import {
  isConfigPath,
  isExcludedPath,
  isManifestPath,
  isMigrationOrSchemaPath,
  isSensitivePath,
  isSupportedSourcePath,
  isTestPath,
  languageForPath,
  localImportCandidates,
  normalizeRepoPath
} from '../utils/path-validation.js';
import { CODE_INTELLIGENCE_LIMITS } from '../config/code-intelligence.config.js';


function isRecordableForSource(path) {
  if (!path) return false;
  if (isExcludedPath(path) || isSensitivePath(path)) return false;
  return (
    isSupportedSourcePath(path) ||
    isManifestPath(path) ||
    isConfigPath(path) ||
    isMigrationOrSchemaPath(path) ||
    isTestPath(path)
  );
}


function relatedTestCandidates(path) {
  const normalized = normalizeRepoPath(path);
  if (!normalized || isTestPath(normalized)) return [];

  const parts = normalized.split('/');
  const fileName = parts.pop();
  const dir = parts.join('/');
  const stem = fileName.replace(/\.[^.]+$/, '');
  const baseStem = stem.replace(/\.(?:service|controller|handler|client|repository)$/i, '');
  const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')) : '.js';
  const testExt = extension === '.ts' || extension === '.tsx' ? extension : '.js';
  const candidates = [
    `${dir}/${stem}.test${testExt}`,
    `${dir}/${baseStem}.test${testExt}`,
    `tests/${stem}.test${testExt}`,
    `test/${stem}.test${testExt}`,
    `${dir}/__tests__/${stem}.test${testExt}`
  ].map(candidate => normalizeRepoPath(candidate)).filter(Boolean);

  return [...new Set(candidates)].slice(0, 3);
}


export class SourceCollectorService {

  constructor({
    symbolExtractor,
    limits = {}
  } = {}) {
    this.symbolExtractor = symbolExtractor;
    this.limits = { ...CODE_INTELLIGENCE_LIMITS, ...limits };
  }


  async fetchFile({
    client,
    repository,
    commitHash,
    path,
    maxBytes,
    optional = false,
    origin
  }) {

    try {
      const file = await client.getRepositoryFile(
        repository.workspace,
        repository.repositorySlug,
        commitHash,
        path,
        { maxBytes }
      );

      return {
        ok: true,
        file: {
          path,
          repositoryId: repository.id,
          commitHash,
          language: languageForPath(path),
          content: file.text,
          bytes: file.bytes,
          testFile: isTestPath(path),
          origin: origin || 'CHANGED',
          truncated: false
        }
      };
    } catch (error) {
      const code = error?.code || 'FETCH_FAILED';
      if (['AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED', 'RATE_LIMITED', 'REQUEST_BUDGET_EXHAUSTED', 'PROVIDER_TIMEOUT'].includes(code)) {
        return { ok: false, terminal: true, code, error };
      }
      return { ok: false, terminal: false, code, error, optional };
    }
  }


  async collectPullRequestSources({
    client,
    repositoriesById,
    changedFiles = [],
    maxDepth = this.limits.maxDependencyDepth,
    maxFiles = this.limits.maxSourceFiles,
    maxTotalBytes = this.limits.maxTotalSourceBytes,
    maxFileBytes = this.limits.maxFileBytes
  }) {

    const files = new Map();
    const attempts = new Set();
    const warnings = [];
    const skipped = [];
    let totalBytes = 0;
    let truncated = false;
    let terminalError = null;

    function recordSkip(file, origin, status, extra = {}) {
      skipped.push({
        path: file.path,
        repositoryId: file.repositoryId,
        origin,
        status,
        ...extra
      });
    }

    // Nested function declarations do not inherit the class instance as
    // `this`, so bind the fetch helper explicitly.
    const fetchFile = options => this.fetchFile(options);

    async function tryFetch(file, origin, optional = false) {
      if (files.size >= maxFiles) {
        truncated = true;
        return null;
      }
      const key = `${file.repositoryId}|${file.commitHash}|${file.path}|${origin}`;
      if (attempts.has(key)) return files.get(`${file.repositoryId}|${file.path}`) || null;
      attempts.add(key);

      const record = files.get(`${file.repositoryId}|${file.path}`);
      if (record) return record;

      const repository = repositoriesById.get(file.repositoryId);
      if (!repository) {
        recordSkip(file, origin, 'REPOSITORY_UNAVAILABLE');
        return null;
      }

      const result = await fetchFile({
        client,
        repository,
        commitHash: file.commitHash,
        path: file.path,
        maxBytes: maxFileBytes,
        optional,
        origin
      });

      if (result.ok) {
        if (totalBytes + result.file.bytes > maxTotalBytes) {
          truncated = true;
          recordSkip(file, origin, 'SOURCE_BYTE_LIMIT');
          return null;
        }
        totalBytes += result.file.bytes;
        result.file.origin = origin;
        files.set(`${file.repositoryId}|${file.path}`, result.file);
        return result.file;
      }

      if (result.terminal) {
        terminalError = result.error;
        return null;
      }

      if (!optional) {
        recordSkip(file, origin, result.code);
        if (result.code !== 'RESOURCE_NOT_FOUND') {
          warnings.push({
            code: 'SOURCE_FILE_UNAVAILABLE',
            message: `A ${origin.toLowerCase()} file could not be retrieved (${result.code}).`
          });
        }
      }
      return null;
    }

    // 1. Changed files, direct production config/manifests/tests.
    const changedCandidates = changedFiles
      .filter(file => file.changeType !== 'DELETED' && file.changeType !== 'BINARY' && isRecordableForSource(file.path))
      .slice(0, maxFiles);

    for (const file of changedFiles) {
      if (file.changeType === 'DELETED' || file.changeType === 'BINARY') {
        recordSkip(file, 'CHANGED', file.changeType === 'BINARY' ? 'BINARY_FILE' : 'DELETED_FILE');
      } else if (isSensitivePath(file.path) || isExcludedPath(file.path)) {
        recordSkip(file, 'CHANGED', 'EXCLUDED_OR_SENSITIVE_PATH');
      } else if (!isSupportedSourcePath(file.path) && !isManifestPath(file.path) && !isConfigPath(file.path) && !isMigrationOrSchemaPath(file.path)) {
        recordSkip(file, 'CHANGED', 'UNSUPPORTED_FILE_TYPE');
      } else if (!changedCandidates.some(candidate => candidate.path === file.path && candidate.repositoryId === file.repositoryId)) {
        recordSkip(file, 'CHANGED', 'SOURCE_FILE_LIMIT');
        truncated = true;
      }
    }

    await mapWithConcurrency(changedCandidates, Math.min(this.limits.maxConcurrency, 3), async file => {
      await tryFetch(file, 'CHANGED', false);
    });

    if (terminalError) {
      return {
        files: [...files.values()],
        skipped,
        warnings,
        truncated,
        totalBytes,
        terminalError,
        coverage: { sourceFiles: files.size, skipped: skipped.length }
      };
    }

    // 2. Existing related test candidates (best effort; missing is not a failure).
    for (const file of changedCandidates) {
      if (files.size >= maxFiles) break;
      if (!isSupportedSourcePath(file.path) || isTestPath(file.path)) continue;
      for (const candidate of relatedTestCandidates(file.path)) {
        if (files.size >= maxFiles) break;
        const testRecord = {
          path: candidate,
          repositoryId: file.repositoryId,
          commitHash: file.commitHash
        };
        if (files.has(`${file.repositoryId}|${candidate}`)) continue;
        await tryFetch(testRecord, 'EXISTING_TEST', true);
        if (terminalError) break;
      }
      if (terminalError) break;
    }

    if (terminalError) {
      return {
        files: [...files.values()],
        skipped,
        warnings,
        truncated,
        totalBytes,
        terminalError,
        coverage: { sourceFiles: files.size, skipped: skipped.length }
      };
    }

    // 3. Bounded local import traversal on collected JS/TS files.
    const analyses = new Map();
    const analysisKey = file => `${file.repositoryId}|${file.path}`;

    for (const file of files.values()) {
      if (!this.symbolExtractor || !['javascript', 'typescript'].includes(file.language)) continue;
      analyses.set(analysisKey(file), this.symbolExtractor.extractFile({
        repositoryId: file.repositoryId,
        commitHash: file.commitHash,
        filePath: file.path,
        source: file.content,
        language: file.language
      }));
    }

    let frontier = files.size > 0
      ? [...files.values()].map(file => ({ file, depth: 0 }))
      : [];

    for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
      const next = [];

      for (const { file } of frontier) {
        if (files.size >= maxFiles) {
          truncated = true;
          break;
        }
        const analysis = analyses.get(analysisKey(file));
        if (!analysis) continue;

        for (const item of analysis.imports || []) {
          if (files.size >= maxFiles) {
            truncated = true;
            break;
          }
          if (typeof item.specifier !== 'string' || !item.specifier.startsWith('.')) continue;

          const candidates = localImportCandidates(file.path, item.specifier);
          let resolvedFile = null;

          for (const candidate of candidates) {
            if (!isRecordableForSource(candidate)) continue;
            const existing = files.get(`${file.repositoryId}|${candidate}`);
            if (existing) {
              resolvedFile = existing;
              break;
            }
            resolvedFile = await tryFetch({
              path: candidate,
              repositoryId: file.repositoryId,
              commitHash: file.commitHash
            }, 'IMPORTED_MODULE', false);
            if (resolvedFile) break;
            if (terminalError) break;
          }

          if (terminalError) break;
          if (resolvedFile && depth + 1 < maxDepth) {
            next.push({ file: resolvedFile, depth: depth + 1 });
          }
        }
        if (terminalError) break;
      }

      if (terminalError) break;
      frontier = next;
    }

    // Imported modules collected during BFS also need symbol/import
    // analysis so they contribute symbols and dependency edges.
    if (this.symbolExtractor) {
      for (const file of files.values()) {
        if (!['javascript', 'typescript'].includes(file.language)) continue;
        if (analyses.has(analysisKey(file))) continue;
        analyses.set(analysisKey(file), this.symbolExtractor.extractFile({
          repositoryId: file.repositoryId,
          commitHash: file.commitHash,
          filePath: file.path,
          source: file.content,
          language: file.language
        }));
      }
    }

    return {
      files: [...files.values()],
      analyses,
      skipped,
      warnings,
      truncated,
      totalBytes,
      terminalError,
      coverage: {
        sourceFiles: files.size,
        skipped: skipped.length,
        sourceBytes: totalBytes
      }
    };
  }


  async collectExistingRepositorySources({
    client,
    repository,
    commitHash,
    issueTerms = [],
    maxFiles = Math.min(16, this.limits.maxSourceFiles),
    maxFileBytes = this.limits.maxFileBytes,
    maxDirectoryEntries = 120,
    maxDepth = this.limits.maxDependencyDepth,
    maxTotalBytes = this.limits.maxTotalSourceBytes
  }) {

    const warnings = [];
    const skipped = [];
    let truncated = false;
    const listed = [];

    try {
      const rootEntries = await client.listRepositoryDirectory(
        repository.workspace,
        repository.repositorySlug,
        commitHash,
        ''
      );
      for (const entry of rootEntries) {
        if (entry?.type === 'commit_file' && entry.path) listed.push(entry);
      }

      const directories = rootEntries
        .filter(entry => entry?.type === 'commit_directory' && entry.path)
        .slice(0, 8);

      for (const directory of directories) {
        if (listed.length >= maxDirectoryEntries) {
          truncated = true;
          break;
        }
        const entries = await client.listRepositoryDirectory(
          repository.workspace,
          repository.repositorySlug,
          commitHash,
          directory.path
        );
        for (const entry of entries) {
          if (entry?.type === 'commit_file' && entry.path) listed.push(entry);
          if (listed.length >= maxDirectoryEntries) {
            truncated = true;
            break;
          }
        }
      }
    } catch (error) {
      if (['AUTHORIZATION_EXPIRED', 'REPOSITORY_ACCESS_DENIED', 'RATE_LIMITED', 'REQUEST_BUDGET_EXHAUSTED', 'PROVIDER_TIMEOUT'].includes(error?.code)) {
        return {
          files: [],
          candidateMatches: [],
          skipped,
          warnings: [{ code: 'REPOSITORY_TREE_UNAVAILABLE', message: 'Repository structure could not be inspected.' }],
          truncated: true,
          terminalError: error,
          coverage: { filesDiscovered: 0, filesAnalyzed: 0 }
        };
      }
      warnings.push({ code: 'REPOSITORY_TREE_PARTIAL', message: 'Repository directory listing was incomplete.' });
    }

    const terms = (issueTerms || [])
      .map(term => String(term || '').toLowerCase().trim())
      .filter(term => term.length >= 3)
      .filter((term, index, list) => list.indexOf(term) === index)
      .slice(0, 20);

    const rank = path => {
      const lower = path.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (lower.includes(term)) score += 3;
      }
      if (isManifestPath(path)) score += 1;
      if (isConfigPath(path)) score += 1;
      if (isMigrationOrSchemaPath(path)) score += 1;
      if (isSupportedSourcePath(path)) score += 1;
      return score;
    };

    const eligible = listed
      .map(entry => ({ path: normalizeRepoPath(entry.path), size: entry.size }))
      .filter(entry => entry.path && isRecordableForSource(entry.path))
      .filter(entry => !entry.size || entry.size <= maxFileBytes)
      .sort((a, b) => rank(b.path) - rank(a.path) || a.path.localeCompare(b.path));

    // Ranked directory hits seed the analysis, leaving room in the bounded
    // file budget to fetch local imports they reference.
    const seedLimit = Math.min(8, maxFiles);
    const selected = eligible.slice(0, seedLimit);

    if (eligible.length > selected.length) truncated = true;

    const filesByPath = new Map();
    const queuedPaths = new Set();
    let totalBytes = 0;
    let terminalError = null;

    const buildCandidateMatches = () => [...filesByPath.values()].map(file => ({
      path: file.path,
      repositoryId: file.repositoryId,
      commitHash: file.commitHash,
      relevance: rank(file.path),
      relationship: 'CODE_SEARCH_CANDIDATE'
    })).filter(item => item.relevance > 0);

    const earlyReturn = () => ({
      files: [...filesByPath.values()],
      candidateMatches: buildCandidateMatches(),
      skipped,
      warnings,
      truncated,
      terminalError,
      coverage: {
        filesDiscovered: listed.length,
        filesAnalyzed: filesByPath.size,
        candidates: buildCandidateMatches().length
      }
    });

    // Fetch seed files concurrently up to the collector concurrency limit,
    // then apply them in deterministic rank order so byte/file budgets and
    // skipped lists stay stable.
    const seedResults = await mapWithConcurrency(
      selected,
      Math.min(this.limits.maxConcurrency, 3),
      candidate => this.fetchFile({
        client,
        repository,
        commitHash,
        path: candidate.path,
        maxBytes: maxFileBytes,
        optional: false,
        origin: 'EXISTING_REPOSITORY'
      })
    );

    for (const [index, result] of seedResults.entries()) {
      const candidate = selected[index];

      if (result.ok) {
        if (totalBytes + result.file.bytes > maxTotalBytes) {
          truncated = true;
          skipped.push({ path: candidate.path, status: 'SOURCE_BYTE_LIMIT', origin: 'EXISTING_REPOSITORY' });
          continue;
        }
        totalBytes += result.file.bytes;
        filesByPath.set(result.file.path, result.file);
        queuedPaths.add(result.file.path);
      } else if (result.terminal) {
        terminalError = result.error;
        return earlyReturn();
      } else {
        skipped.push({ path: candidate.path, status: result.code, origin: 'EXISTING_REPOSITORY' });
      }
    }

    // Follow relative imports of collected files with the same bounded
    // traversal used for pull-request sources. Without this a manual
    // association can extract imports but never fetch their targets, so
    // dependency resolution reports every relative import as unresolved.
    const analyses = new Map();

    const ensureAnalysis = file => {
      const key = `${file.repositoryId}|${file.path}`;
      if (!analyses.has(key)) {
        analyses.set(key, this.symbolExtractor.extractFile({
          repositoryId: file.repositoryId,
          commitHash: file.commitHash,
          filePath: file.path,
          source: file.content,
          language: file.language || languageForPath(file.path)
        }));
      }
      return analyses.get(key);
    };

    if (this.symbolExtractor) {
      let frontier = [...filesByPath.values()];

      for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
        const next = [];
        const queued = new Set();

        for (const file of frontier) {
          if (!['javascript', 'typescript'].includes(file.language)) continue;
          const analysis = ensureAnalysis(file);

          for (const item of analysis.imports || []) {
            if (typeof item.specifier !== 'string' || !item.specifier.startsWith('.')) continue;
            if (filesByPath.size >= maxFiles) {
              truncated = true;
              break;
            }

            const candidates = localImportCandidates(file.path, item.specifier);
            let resolved = null;

            for (const candidate of candidates) {
              if (!isRecordableForSource(candidate)) continue;
              const existing = filesByPath.get(candidate);
              if (existing) {
                resolved = existing;
                break;
              }
              const result = await this.fetchFile({
                client,
                repository,
                commitHash,
                path: candidate,
                maxBytes: maxFileBytes,
                optional: true,
                origin: 'IMPORTED_MODULE'
              });
              if (result.ok) {
                if (totalBytes + result.file.bytes > maxTotalBytes) {
                  truncated = true;
                  break;
                }
                totalBytes += result.file.bytes;
                result.file.origin = 'IMPORTED_MODULE';
                filesByPath.set(result.file.path, result.file);
                resolved = result.file;
                break;
              }
              if (result.terminal) {
                terminalError = result.error;
                break;
              }
            }

            if (terminalError) return earlyReturn();
            if (resolved && depth + 1 < maxDepth &&
              queuedPaths.has(resolved.path) === false &&
              !queued.has(resolved.path)) {
              queued.add(resolved.path);
              queuedPaths.add(resolved.path);
              next.push(resolved);
            }
          }

          if (terminalError) return earlyReturn();
          if (filesByPath.size >= maxFiles) break;
        }

        frontier = next;
      }
    }

    const files = [...filesByPath.values()];
    const candidateMatches = buildCandidateMatches();

    return {
      files,
      candidateMatches,
      skipped,
      warnings,
      truncated,
      terminalError: null,
      coverage: {
        filesDiscovered: listed.length,
        filesAnalyzed: files.length,
        candidates: candidateMatches.length
      }
    };
  }
}
