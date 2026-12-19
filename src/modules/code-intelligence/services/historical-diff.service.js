/**
 * Deterministic historical implementation comparison.
 *
 * Compares changed files, symbols, implementation patterns and dependencies
 * between the current change and summarized historical Bitbucket PRs.
 * A merged PR is not proof of a successful fix; outcomes are explicitly
 * classified as MERGED_IMPLEMENTATION, DOCUMENTED_MITIGATION,
 * OBSERVED_VERIFICATION or UNKNOWN_EFFECTIVENESS.
 */

import { createHash } from 'node:crypto';

import {
  HISTORICAL_SIMILARITY_WEIGHTS
} from '../config/code-intelligence.config.js';
import {
  parseBitbucketPullRequestUrl
} from './repository-resolution.service.js';


function hashId(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function uniqueStrings(values) {
  return [...new Set(
    (values || [])
      .map(value => String(value || '').trim())
      .filter(Boolean)
  )];
}

function jaccard(left, right) {
  const a = new Set(uniqueStrings(left));
  const b = new Set(uniqueStrings(right));
  if (a.size === 0 && b.size === 0) return null;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? null : intersection / union;
}

function round(value) {
  return value === null ? null : Math.round(value * 1000) / 1000;
}

function classifyOutcome(change) {
  if (change.outcome === 'OBSERVED_VERIFICATION' || change.verificationEvidence === true) {
    return 'OBSERVED_VERIFICATION';
  }
  if (change.outcome === 'DOCUMENTED_MITIGATION' || change.documentedMitigation === true) {
    return 'DOCUMENTED_MITIGATION';
  }
  if (change.merged || /merged/i.test(String(change.state || ''))) {
    return 'MERGED_IMPLEMENTATION';
  }
  if (change.outcome && [
    'MERGED_IMPLEMENTATION',
    'DOCUMENTED_MITIGATION',
    'OBSERVED_VERIFICATION',
    'UNKNOWN_EFFECTIVENESS'
  ].includes(change.outcome)) {
    return change.outcome;
  }
  return 'UNKNOWN_EFFECTIVENESS';
}

function outcomeScore(classification) {
  switch (classification) {
    case 'OBSERVED_VERIFICATION': return 1;
    case 'DOCUMENTED_MITIGATION': return 0.75;
    case 'MERGED_IMPLEMENTATION': return 0.5;
    default: return 0;
  }
}

function patternTokens(change) {
  return uniqueStrings([
    ...(change.patterns || []),
    ...(change.changedFiles || []).map(path => {
      const name = String(path).split('/').pop() || '';
      const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
      return `extension:${extension}`;
    }),
    ...(change.riskCategories || []).map(category => `risk:${category}`)
  ]);
}


export class HistoricalDiffService {

  compareImplementation({ current, historical }) {

    const weights = HISTORICAL_SIMILARITY_WEIGHTS;
    const dimensions = {};
    const missingDimensions = [];

    const addDimension = (name, score) => {
      if (score === null || score === undefined || !Number.isFinite(score)) {
        dimensions[name] = { score: null, weight: weights[name], contribution: null, available: false };
        missingDimensions.push(name);
        return;
      }
      dimensions[name] = {
        score: round(score),
        weight: weights[name],
        contribution: round(score * weights[name]),
        available: true
      };
    };

    addDimension('fileOverlap', historical.changedFiles
      ? jaccard(current.changedFiles || [], historical.changedFiles)
      : null);

    addDimension('symbolOverlap', historical.symbols
      ? jaccard(current.symbols || [], historical.symbols)
      : null);

    addDimension('implementationPattern', historical.patterns
      ? jaccard(patternTokens(current), patternTokens(historical))
      : null);

    addDimension('dependencyOverlap', historical.dependencies
      ? jaccard(current.dependencies || [], historical.dependencies)
      : null);

    const outcome = classifyOutcome(historical);
    addDimension('historicalOutcomeEvidence', historical.outcomeEvidence === false
      ? null
      : outcomeScore(outcome));

    let weightedSum = 0;
    let weightTotal = 0;
    for (const dimension of Object.values(dimensions)) {
      if (!dimension.available) continue;
      weightedSum += dimension.score * dimension.weight;
      weightTotal += dimension.weight;
    }

    const score = weightTotal === 0 ? null : round(weightedSum / weightTotal);

    let strategy;
    if (score === null) strategy = 'GENERATE';
    else if (score >= 0.85 && outcome !== 'UNKNOWN_EFFECTIVENESS') strategy = 'REUSE';
    else if (score >= 0.5) strategy = 'ADAPT';
    else if (score >= 0.25) strategy = 'REFERENCE';
    else strategy = 'GENERATE';

    return {
      score,
      percent: score === null ? null : Math.round(score * 100),
      dimensions,
      missingDimensions,
      outcome,
      effectiveness: outcome,
      strategy,
      caution: outcome === 'MERGED_IMPLEMENTATION'
        ? 'A merged pull request does not independently prove that the underlying problem was resolved.'
        : outcome === 'UNKNOWN_EFFECTIVENESS'
          ? 'The effectiveness of this historical implementation is unknown.'
          : outcome === 'OBSERVED_VERIFICATION'
            ? 'Observed verification evidence supports considering reuse, subject to compatibility checks.'
            : 'Documented mitigation exists; validate compatibility and outcome before reuse.'
    };
  }


  async enrich({
    client,
    current,
    historicalCandidates = [],
    explicitHistoricalAssociations = [],
    pullRequestService,
    sourceCollector,
    limits,
    repositoriesById = new Map()
  }) {

    const warnings = [];
    const associations = [];
    const seen = new Set();

    const pushAssociation = association => {
      const key = `${association.workspace}/${association.repositorySlug}/${association.pullRequestId}`.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      associations.push(association);
    };

    for (const explicit of explicitHistoricalAssociations || []) {
      const parsed = parseBitbucketPullRequestUrl(explicit?.url);
      if (!parsed) continue;
      pushAssociation({
        ...parsed,
        issueKey: explicit.issueKey || null,
        outcome: explicit.outcome || null,
        merged: explicit.merged ?? true,
        associationType: 'EXPLICIT_HISTORICAL_PR'
      });
    }

    for (const candidate of historicalCandidates || []) {
      for (const pr of candidate?.pullRequests || []) {
        const parsed = parseBitbucketPullRequestUrl(pr?.url);
        if (!parsed) continue;
        pushAssociation({
          ...parsed,
          issueKey: candidate.key || null,
          merged: /merged/i.test(String(pr.status || pr.state || '')),
          state: pr.status || pr.state || null,
          associationType: 'CODE_SEARCH_CANDIDATE',
          outcome: null
        });
      }
    }

    const maxComparisons = limits.maxHistoricalComparisons;
    const selected = associations.slice(0, maxComparisons);
    const historicalChanges = [];

    for (const association of selected) {
      try {
        if (!pullRequestService || !sourceCollector || !client) break;

        const collected = await pullRequestService.collectBitbucketPullRequest(association, {
          limits,
          client
        });

        const sourceResult = await sourceCollector.collectPullRequestSources({
          client,
          repositoriesById: new Map(collected.repositories.map(repo => [repo.id, repo])),
          changedFiles: collected.changedFiles,
          maxDepth: 1,
          maxFiles: Math.min(8, limits.maxSourceFiles),
          maxTotalBytes: limits.maxTotalSourceBytes,
          maxFileBytes: limits.maxFileBytes
        });

        const analyses = sourceResult.analyses instanceof Map
          ? [...sourceResult.analyses.values()]
          : Object.values(sourceResult.analyses || {});
        const symbols = [];
        const dependencies = [];
        for (const analysis of analyses) {
          for (const symbol of analysis.symbols || []) symbols.push(symbol.name);
          for (const item of analysis.imports || []) {
            if (item.specifier) dependencies.push(item.specifier);
          }
        }

        const historical = {
          id: `historical:${hashId([association.workspace, association.repositorySlug, association.pullRequestId, association.issueKey])}`,
          issueKey: association.issueKey || null,
          pullRequestId: association.pullRequestId,
          repositoryId: collected.pullRequest.sourceRepositoryId,
          workspace: collected.pullRequest.sourceWorkspace || association.workspace,
          repositorySlug: collected.pullRequest.sourceRepositorySlug || association.repositorySlug,
          commitHash: collected.pullRequest.sourceCommit,
          url: association.url || collected.pullRequest.url,
          changedFiles: collected.changedFiles.map(file => file.path),
          symbols: uniqueStrings(symbols),
          dependencies: uniqueStrings(dependencies),
          patterns: uniqueStrings(collected.changedFiles.map(file => file.changeType)),
          merged: Boolean(association.merged || /merged/i.test(String(collected.pullRequest.state || ''))),
          outcome: association.outcome,
          associationType: association.associationType,
          coverage: {
            files: collected.changedFiles.length,
            sourceFilesAnalyzed: sourceResult.files?.length || 0,
            truncated: Boolean(collected.truncated || sourceResult.truncated)
          }
        };

        const comparison = this.compareImplementation({ current, historical });

        historicalChanges.push({
          ...historical,
          ...comparison
        });
      } catch (error) {
        warnings.push({
          code: 'HISTORICAL_CODE_ENRICHMENT_PARTIAL',
          message: `Historical implementation ${association.issueKey || association.pullRequestId || 'candidate'} could not be fully analysed (${error?.code || 'UNAVAILABLE'}).`
        });
      }
    }

    if (associations.length > selected.length) {
      warnings.push({
        code: 'HISTORICAL_CODE_LIMIT_REACHED',
        message: `Historical code comparison was limited to ${maxComparisons} pull request(s).`
      });
    }

    if (associations.length === 0 && (historicalCandidates || []).length > 0) {
      warnings.push({
        code: 'HISTORICAL_CODE_UNAVAILABLE',
        message: 'Historical candidates did not include accessible Bitbucket pull request links; source-aware historical comparison is unavailable.'
      });
    }

    return {
      historicalChanges,
      warnings,
      truncated: associations.length > selected.length
    };
  }
}
