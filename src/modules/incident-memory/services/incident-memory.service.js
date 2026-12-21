/**
 * M2 — Incident Memory analysis service.
 *
 * Answers the question "Have we seen this failure before?" for the
 * engineering change described by an M0 context snapshot.
 *
 * Pipeline:
 *
 *   1. Validate the snapshot identity and structure.
 *   2. Assess upstream source coverage (for partial results).
 *   3. Build the change profile and extract historical records.
 *   4. Score records with the hybrid similarity engine and rank them.
 *   5. Detect recurring root-cause patterns.
 *   6. Identify relevant postmortems.
 *   7. Build evidence, findings and the graph overlay.
 *   8. Return a result that follows the shared module-result contract.
 *
 * This service performs no network I/O. It only reads the snapshot,
 * which keeps it fast, deterministic and independently testable.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../../shared/contracts/module-result.js';

import {
  INCIDENT_MEMORY_VERSION,
  SIMILARITY_WEIGHTS,
  RELEVANCE_TIERS,
  LIMITS
} from '../config/incident-memory.config.js';

import {
  IncidentMemoryInputError,
  isValidSnapshotId,
  validateIncidentMemoryInput,
  assessSourceCoverage
} from './input-validation.service.js';

import {
  buildChangeProfile,
  extractHistoricalRecords,
  RECORD_RELATIONSHIP,
  RECORD_CLASS,
  RECORD_TIMING
} from './record-extraction.service.js';

import {
  rankRecords,
  resolveWeights,
  FIX_EFFECTIVENESS
} from './similarity.service.js';

import {
  buildPreventionActions
} from './prevention.service.js';

import {
  buildResolutionKnowledge,
  detectRecurrences
} from './resolution-knowledge.service.js';

import {
  buildResolutionStrategy
} from './resolution-strategy.service.js';

import {
  detectRootCausePatterns,
  isRelevantMatch
} from './root-cause-pattern.service.js';

import {
  identifyPostmortems
} from './postmortem.service.js';

import {
  buildEvidence,
  buildFindings,
  compareSeverity,
  recordEvidenceId,
  isHistorical
} from './finding-builder.service.js';

import {
  buildGraphOverlay
} from './graph-overlay.service.js';

import {
  buildVerifiedOutcomeReport
} from './verified-outcome-memory.service.js';



export const INCIDENT_MEMORY_MODULE_ID = 'M2';


// Finding categories that describe current work rather than history.
const RELATED_WORK_CATEGORIES = new Set([
  'downstream-risk',
  'open-related-bug'
]);

/**
 * "1 previous incident is" / "2 previous incidents are".
 */
function count(n, singular, plural = `${singular}s`) {

  return `${n} ${n === 1 ? singular : plural}`;

}


const SEVERITY_LEVELS = new Set([
  'informational',
  'low',
  'medium',
  'high',
  'critical'
]);


/**
 * Converts a ranked entry into the serialisable match format returned in
 * module data. Internal token sets are intentionally left out.
 */
function serializeMatch({ record, similarity }) {

  return {

    key: record.key,

    nodeId: record.nodeId,

    recordType: record.recordType,

    relationship: record.relationship,

    // Time and link direction relative to the change. Only HISTORICAL
    // records existed before the change; DOWNSTREAM and OPEN_RELATED
    // records are current work.
    recordClass: record.recordClass || RECORD_CLASS.HISTORICAL,

    timing: record.timing || RECORD_TIMING.UNKNOWN,

    linkRole: record.linkRole || null,

    linkRelationship: record.linkRelationship || null,

    explicitlyLinked:
      record.relationship !== RECORD_RELATIONSHIP.INFERRED,

    origins: record.origins,

    summary: record.summary,

    issueType: record.issueType,

    status: record.status,

    statusCategory: record.statusCategory,

    resolution: record.resolution,

    resolvedAt: record.resolvedAt,

    createdAt: record.createdAt,

    priority: record.priority,

    severity: record.severity,

    slaBreached: record.slaBreached ?? null,

    serviceIds: record.serviceIds,

    mechanisms: record.mechanisms,

    technologies: record.technologies,

    rootCauseStatement: record.rootCauseStatement,

    fixStatement: record.resolutionStatement,

    lessons: record.lessons,

    highImpact: record.highImpact,

    ageDays: record.ageDays,

    recent: record.recent,

    pullRequests: record.pullRequests,

    relevanceScore: similarity.score,

    relevanceTier: similarity.tier,

    dimensions: similarity.dimensions,

    reasons: similarity.reasons,

    cautions: similarity.cautions,

    fixEffectiveness: similarity.effectiveness,

    verification: similarity.verification,

    evidenceRef: recordEvidenceId(record.key)

  };

}


/**
 * Builds the compact Overview summary.
 */
function buildSummary({
  findings,
  matches,
  patterns,
  postmortems,
  coverage,
  prevention,
  strategy,
  recurrences,
  verifiedOutcomes = []
}) {

  const highestOf = list => [...list]
    .map(finding => finding.severity)
    .filter(severity => severity !== 'unknown')
    .sort(compareSeverity)[0];


  // Findings about current work (downstream risks and open related
  // issues) are kept apart from genuine history, so the historical risk
  // never rests on a record that was created after the change.

  const relatedFindings = findings.filter(finding =>
    RELATED_WORK_CATEGORIES.has(finding.category)
  );

  const historicalFindings = findings.filter(finding =>
    !RELATED_WORK_CATEGORIES.has(finding.category)
  );

  const highestHistorical = highestOf(historicalFindings);

  const historicalRisk =
    highestHistorical && highestHistorical !== 'informational'
      ? highestHistorical
      : coverage.complete
        ? 'none-detected'
        : 'unknown';

  const highestRelated = highestOf(relatedFindings);

  const relatedRisk =
    highestRelated && highestRelated !== 'informational'
      ? highestRelated
      : 'none-detected';

  // Overall risk = the worst of history and current related work.

  const overallRisk =
    [historicalRisk, relatedRisk]
      .filter(risk => SEVERITY_LEVELS.has(risk))
      .sort(compareSeverity)[0] ||
    historicalRisk;


  const historical = matches.filter(({ record }) => isHistorical(record));

  const related = matches.filter(({ record }) => !isHistorical(record));

  const previousIncidents = historical.filter(
    ({ record }) => record.recordType === 'INCIDENT'
  );

  const priorFailures = historical.filter(
    ({ record }) => record.recordType === 'PRIOR_FAILURE'
  );

  const downstream = related.filter(
    ({ record }) => record.recordClass === RECORD_CLASS.DOWNSTREAM
  );

  const openRelated = related.filter(
    ({ record }) => record.recordClass === RECORD_CLASS.OPEN_RELATED
  );

  const recurrenceAlerts = findings.filter(
    finding => finding.category === 'recurrence-alert'
  ).length;


  // Headline: what history says first, then current related work.

  let historyPart;

  if (recurrenceAlerts > 0) {
    historyPart = `${count(recurrenceAlerts, 'recurring failure pattern')} from past incidents ${recurrenceAlerts === 1 ? 'applies' : 'apply'} to this change.`;
  } else if (previousIncidents.length > 0) {
    historyPart = `${count(previousIncidents.length, 'previous incident')} ${previousIncidents.length === 1 ? 'is' : 'are'} related to this change.`;
  } else if (priorFailures.length > 0) {
    historyPart = `${count(priorFailures.length, 'prior failure')} ${priorFailures.length === 1 ? 'is' : 'are'} connected to this change.`;
  } else if (historical.length > 0) {
    historyPart = `${count(historical.length, 'relevant past record')} found.`;
  } else if (coverage.complete) {
    historyPart = 'No past failures were found for this kind of change.';
  } else {
    historyPart = 'No past failures were found in the sources that could be searched.';
  }

  const relatedParts = [];

  if (downstream.length > 0) {
    relatedParts.push(
      `${count(downstream.length, 'downstream issue')} ${downstream.length === 1 ? 'depends' : 'depend'} on this change (${downstream.slice(0, 3).map(({ record }) => record.key).join(', ')})`
    );
  }

  if (openRelated.length > 0) {
    relatedParts.push(
      `${count(openRelated.length, 'related issue')} ${openRelated.length === 1 ? 'was' : 'were'} raised after the change (${openRelated.slice(0, 3).map(({ record }) => record.key).join(', ')})`
    );
  }

  const headline = relatedParts.length > 0
    ? `${historyPart} ${relatedParts.join('; ')}.`
    : historyPart;


  return {

    historicalRisk,

    relatedRisk,

    overallRisk,

    headline,

    recurrenceAlerts,

    previousIncidents: previousIncidents.length,

    unresolvedPreviousIncidents: previousIncidents.filter(
      ({ similarity }) =>
        similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED
    ).length,

    priorFailures: priorFailures.length,

    similarHistoricalIssues: historical.filter(
      ({ record }) => record.recordType === 'HISTORICAL_ISSUE'
    ).length,

    historicalRecords: historical.length,

    downstreamRisks: downstream.length,

    openRelatedIssues: openRelated.length,

    unresolvedRelatedIssues: related.filter(
      ({ similarity }) =>
        similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED
    ).length,

    strongMatches: historical.filter(
      ({ similarity }) => similarity.tier === 'strong'
    ).length,

    rootCausePatterns: patterns.length,

    relevantPostmortems: postmortems.length,

    recurrencesAfterFix: recurrences.length,

    preventionChecks: prevention.checks.length,

    preventionChecksWithoutEvidence: prevention.checks.filter(
      check => check.coverage.status === 'no-evidence-found'
    ).length,

    topPreventionCheck: prevention.checks[0]?.title || null,

    topLesson:
      prevention.documentedActions.find(action => action.appliesToChange)?.text ||
      prevention.documentedActions[0]?.text ||
      null,

    resolutionStrategy: strategy.mode,

    verifiedOutcomes: verifiedOutcomes.length,

    verifiedOutcomesStrong: verifiedOutcomes.filter(outcome => outcome.relevanceTier === 'strong').length,

    findingCount: findings.length

  };

}


/**
 * Creates a FAILED result. Used when the snapshot identity is valid but
 * the snapshot itself cannot be analysed.
 */
function failedResult(snapshotId, errors, startedAt) {

  return createModuleResult({

    module: INCIDENT_MEMORY_MODULE_ID,

    snapshotId,

    status: MODULE_STATUS.FAILED,

    summary: {
      historicalRisk: 'unknown',
      headline: 'Historical analysis could not be performed.'
    },

    limitations: errors,

    metadata: {
      analysisVersion: INCIDENT_MEMORY_VERSION,
      durationMs: Date.now() - startedAt
    }

  });

}


/**
 * Runs M2 — Incident Memory against an M0 context snapshot.
 *
 * @param {object} params
 * @param {object} params.snapshot    Validated M0 context snapshot.
 * @param {string} params.snapshotId  Identity of the persisted snapshot.
 * @param {Array}  [params.supplementalDocuments]  Postmortem pages found
 *        by M2's targeted search (optional).
 * @param {object} [params.supplementalSearch]  Status of that search.
 * @param {object} [params.weights]   Optional similarity weights, for
 *        calibration. Invalid weights fall back to the defaults.
 * @returns A module result following the shared contract.
 * @throws IncidentMemoryInputError when the snapshot identity is invalid.
 */
export function analyzeIncidentMemory({
  snapshot,
  snapshotId,
  supplementalDocuments = [],
  supplementalSearch = null,
  weights = null,
  // S3 — Knowledge Retention: verified outcomes already filtered for the
  // current user's Jira access by the S3 loader (never from the client).
  retainedOutcomes = [],
  retentionInfo = null
} = {}) {

  const startedAt = Date.now();


  // 1. The contract requires a snapshot identity for every result.

  if (!isValidSnapshotId(snapshotId)) {

    throw new IncidentMemoryInputError(
      'INVALID_SNAPSHOT_ID',
      'A valid context snapshot ID is required for Incident Memory analysis.'
    );

  }


  const validation = validateIncidentMemoryInput(snapshot);

  if (!validation.valid) {
    return failedResult(snapshotId, validation.errors, startedAt);
  }


  // 2. Source coverage.

  const coverage = assessSourceCoverage(snapshot);


  // 3. Change profile and historical records.

  const change = buildChangeProfile(snapshot);

  const extraction = extractHistoricalRecords(snapshot, change);


  // 4. Hybrid similarity ranking.

  const activeWeights = resolveWeights(weights);

  const ranked = rankRecords(change, extraction.records, activeWeights);

  const relevant = ranked.filter(isRelevantMatch);

  const matches = relevant.slice(0, LIMITS.maxMatches);

  // Only records that existed before the change are history. Downstream
  // and newer related records are reported, but they must not feed
  // recurrence patterns, prevention checks or the historical fix
  // strategy, which all assume the record is a past failure.

  const historicalRelevant = relevant.filter(({ record }) => isHistorical(record));

  const historicalMatches = matches.filter(({ record }) => isHistorical(record));


  // 5. Root-cause patterns (computed over every relevant past record).

  const patterns = detectRootCausePatterns(change, historicalRelevant);


  // 6. Postmortems.

  const postmortems = identifyPostmortems(
    snapshot,
    change,
    matches.map(({ record }) => record.key),
    supplementalDocuments
  );


  // 7. Prevention actions, recurrence after fixes and fix strategy.

  const prevention = buildPreventionActions({
    change,
    matches: historicalMatches,
    patterns,
    postmortems
  });

  const recurrences = detectRecurrences(historicalMatches);

  const strategy = buildResolutionStrategy({
    change,
    matches: historicalMatches,
    recurrences
  });

  const knowledge = buildResolutionKnowledge({
    change,
    matches: historicalMatches,
    patterns,
    postmortems,
    recurrences,
    strategy
  });

  // Verified outcomes retained by S3 (permission-filtered before this
  // pure analysis). They are kept apart from historical Jira records so
  // provenance is always explicit.
  const verifiedOutcomeReport = buildVerifiedOutcomeReport({
    snapshot,
    retainedOutcomes
  });


  // 8. Evidence, findings and graph overlay.

  const evidence = buildEvidence(matches, postmortems);

  // Optional Bitbucket code evidence (already bounded and redacted by M0).
  // Only referenced records are copied; raw source content is never present.
  const codeContext = snapshot?.context?.codeContext?.provider === 'bitbucket'
    ? snapshot.context.codeContext
    : null;

  if (codeContext) {
    const existingEvidenceIds = new Set(evidence.map(item => item.id));
    for (const record of (codeContext.evidence || []).slice(0, 30)) {
      if (!record?.id || existingEvidenceIds.has(record.id)) continue;
      existingEvidenceIds.add(record.id);
      evidence.push({
        id: record.id,
        type: 'CODE_EVIDENCE',
        sources: ['bitbucket'],
        reference: record.reference || null,
        title: record.description || 'Bitbucket code evidence',
        kind: record.kind || 'code-evidence'
      });
    }
  }

  for (const outcome of verifiedOutcomeReport.outcomes) {
    evidence.push({
      id: outcome.evidenceRef,
      type: 'VERIFIED_OUTCOME',
      sources: ['knowledgeRetention'],
      reference: outcome.id,
      nodeId: `issue:${outcome.sourceIssueKey}`,
      title: outcome.actionTitle,
      relationship: 'VERIFIED_OUTCOME',
      provenance: outcome.provenance,
      relevanceScore: outcome.relevanceScore,
      reasons: outcome.reasons,
      cautions: outcome.cautions
    });
  }

  const findings = buildFindings({
    change,
    matches,
    patterns,
    postmortems,
    coverage,
    recurrences,
    preventionChecks: prevention.checks
  });

  if (codeContext) {
    const codeEvidenceIds = (codeContext.findings || [])
      .flatMap(finding => [
        `evidence:code:finding:${finding.id}`,
        ...(finding.evidenceIds || [])
      ])
      .filter(Boolean);
    findings.push({
      id: 'M2:code-context',
      category: 'code-context',
      title: `${count((codeContext.changedFiles || []).length, 'changed code file')} and ${count((codeContext.findings || []).length, 'code risk finding')} from Bitbucket`,
      severity: 'informational',
      description: (codeContext.changedFiles || []).slice(0, 5).map(file => `${file.path} (${file.changeType})`).join('; ')
        || 'No changed files were observed in the authorized Bitbucket code context.',
      recommendation: 'Use the code footprint as evidence when reviewing historical matches; code risks are deterministic heuristics, not proven causes.',
      evidenceRefs: [...new Set(codeEvidenceIds)].slice(0, 20),
      graphNodeIds: []
    });
  }

  if (verifiedOutcomeReport.outcomes.length > 0) {
    const graphNodeIds = new Set((snapshot?.graph?.nodes || []).map(node => node.id));
    findings.push({
      id: 'M2:verified-outcomes',
      category: 'verified-outcome',
      title: `${count(verifiedOutcomeReport.outcomes.length, 'retained verified outcome')} from earlier changes ${verifiedOutcomeReport.outcomes.length === 1 ? 'is' : 'are'} relevant`,
      severity: 'informational',
      description: verifiedOutcomeReport.outcomes
        .slice(0, 4)
        .map(outcome => `${outcome.sourceIssueKey}: ${outcome.actionTitle}${outcome.lesson ? ` — ${outcome.lesson}` : ''}`)
        .join('; '),
      recommendation: 'Review these verified outcomes as candidates to reuse or adapt; confirm they fit this change before relying on them.',
      evidenceRefs: verifiedOutcomeReport.outcomes.map(outcome => outcome.evidenceRef),
      graphNodeIds: verifiedOutcomeReport.outcomes
        .map(outcome => `issue:${outcome.sourceIssueKey}`)
        .filter(nodeId => graphNodeIds.has(nodeId))
    });
  }

  const { overlay, unresolvedNodeIds } = buildGraphOverlay({
    graph: snapshot.graph,
    change,
    matches,
    postmortems,
    patterns,
    verifiedOutcomes: verifiedOutcomeReport.outcomes
  });


  // Limitations.

  const limitations = [...coverage.limitations];

  if (extraction.truncated) {
    limitations.push(
      `Only the first ${LIMITS.maxRecords} historical records were evaluated.`
    );
  }

  if (relevant.length > matches.length) {
    limitations.push(
      `${relevant.length - matches.length} additional relevant records were omitted from the response.`
    );
  }

  if (unresolvedNodeIds.length > 0) {
    limitations.push(
      `${unresolvedNodeIds.length} referenced entities are not present in the context graph and were not highlighted.`
    );
  }

  if (codeContext && (
    codeContext.status === 'partial' ||
    codeContext.coverage?.truncated === true ||
    codeContext.coverage?.dependencyGraphComplete === false
  )) {
    limitations.push(
      'Bitbucket code context was partial or bounded, so historical similarity based on code files, symbols and dependencies may be incomplete.'
    );
  }

  if (codeContext && (codeContext.historicalChanges || []).some(change =>
    change.outcome === 'MERGED_IMPLEMENTATION' || change.outcome === 'UNKNOWN_EFFECTIVENESS'
  )) {
    limitations.push(
      'A merged historical pull request is not proof that its change resolved the underlying problem.'
    );
  }

  // Targeted postmortem search. "not-required" (nothing to search for)
  // and "skipped" (Confluence access already reported by M0) need no
  // extra limitation.

  if (
    supplementalSearch &&
    !['collected', 'not-required', 'skipped'].includes(supplementalSearch.status)
  ) {
    limitations.push(
      supplementalSearch.message ||
      (supplementalSearch.status === 'partial'
        ? 'Some postmortem pages could not be read, so documented lessons may be incomplete.'
        : 'The postmortem search did not complete, so postmortems that only mention related incidents may be missing.')
    );
  }

  limitations.push(
    'Semantic similarity uses TF-IDF over words, phrases and synonyms; embedding-based semantic search is not available.'
  );

  // S3 — Knowledge Retention integration. Only reported when a retention
  // provider was consulted, so analyses without S3 stay unchanged.
  if (retentionInfo?.checked) {
    for (const warning of retentionInfo.warnings || []) {
      limitations.push(
        typeof warning === 'string' ? warning : warning?.message || 'Retained verified outcomes could not be loaded.'
      );
    }
    if (retentionInfo.hiddenCount > 0) {
      limitations.push('Some retained outcomes come from changes you cannot open and were not considered.');
    }
    limitations.push(
      'Retained verified outcomes come from ChangeLens Knowledge Retention; their relevance is inferred and is evidence to consider, not proof they apply to this change.'
    );
  }


  // 9. Contract-compliant result.

  return createModuleResult({

    module: INCIDENT_MEMORY_MODULE_ID,

    snapshotId,

    status: coverage.complete
      ? MODULE_STATUS.COMPLETED
      : MODULE_STATUS.PARTIAL,

    summary: buildSummary({
      findings,
      matches,
      patterns,
      postmortems,
      coverage,
      prevention,
      strategy,
      recurrences,
      verifiedOutcomes: verifiedOutcomeReport.outcomes
    }),

    findings,

    graphOverlay: overlay,

    evidence,

    limitations,

    data: {

      changeProfile: {
        issueKey: change.key,
        nodeId: change.nodeId,
        mechanisms: change.mechanisms,
        technologies: change.technologies,
        labels: change.labels,
        components: change.components,
        associatedServiceIds: Array.from(change.serviceIds)
      },

      historicalMatches: matches.map(serializeMatch),

      previousIncidents: historicalMatches
        .filter(({ record }) => record.recordType === 'INCIDENT')
        .map(({ record }) => record.key),

      priorFailures: historicalMatches
        .filter(({ record }) => record.recordType === 'PRIOR_FAILURE')
        .map(({ record }) => record.key),

      similarHistoricalIssues: historicalMatches
        .filter(({ record }) => record.recordType === 'HISTORICAL_ISSUE')
        .map(({ record }) => record.key),

      downstreamRisks: matches
        .filter(({ record }) => record.recordClass === RECORD_CLASS.DOWNSTREAM)
        .map(({ record }) => record.key),

      openRelatedIssues: matches
        .filter(({ record }) => record.recordClass === RECORD_CLASS.OPEN_RELATED)
        .map(({ record }) => record.key),

      rootCausePatterns: patterns,

      postmortems,

      preventionChecks: prevention.checks,

      documentedPreventionActions: prevention.documentedActions,

      recurrencesAfterFix: recurrences,

      resolutionStrategy: strategy,

      resolutionKnowledge: knowledge,

      // Optional M0 code footprint. Present only when authorized Bitbucket
      // code context was collected, so older results keep their shape.
      ...(change.codeFootprint ? { codeFootprint: change.codeFootprint } : {}),

      // Kept for backward compatibility with earlier consumers.
      resolutionRelationships: knowledge.relationships,

      // S3 retained verified outcomes relevant to this change, with their
      // provenance (source change, verification, sign-off).
      verifiedOutcomes: verifiedOutcomeReport.outcomes,

      verifiedOutcomesIgnored: verifiedOutcomeReport.ignored,

      sourceCoverage: {
        ...coverage.sources,
        ...(supplementalSearch
          ? { postmortemSearch: supplementalSearch }
          : {})
      },

      scoring: {
        weights: activeWeights,
        defaultWeights: SIMILARITY_WEIGHTS,
        tiers: RELEVANCE_TIERS,
        note: 'Relevance scores rank historical records; they are not probabilities and do not prove causality.'
      }

    },

    metadata: {

      analysisVersion: INCIDENT_MEMORY_VERSION,

      issueKey: change.key,

      durationMs: Date.now() - startedAt,

      statistics: {
        recordsEvaluated: extraction.records.length,
        relevantRecords: relevant.length,
        weakInferredExcluded: ranked.length - relevant.length,
        recordsTruncated: extraction.truncated
      }

    }

  });

}
