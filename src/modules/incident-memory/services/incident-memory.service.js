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
  RECORD_RELATIONSHIP
} from './record-extraction.service.js';

import {
  rankRecords,
  FIX_EFFECTIVENESS
} from './similarity.service.js';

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
  documentEvidenceId
} from './finding-builder.service.js';

import {
  buildGraphOverlay
} from './graph-overlay.service.js';

import {
  detectMechanisms
} from './text-analysis.service.js';


export const INCIDENT_MEMORY_MODULE_ID = 'M2';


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
 * Builds the logical Resolution Knowledge Graph relationships that M2 can
 * support from the snapshot. They are returned in module data only and
 * are not persisted or merged into the M0 graph.
 */
function buildResolutionRelationships({
  change,
  matches,
  patterns,
  postmortems
}) {

  const relationships = [];


  for (const { record, similarity } of matches) {

    if (record.relationship === RECORD_RELATIONSHIP.INFERRED) {

      relationships.push({
        type: 'SIMILAR_TO',
        source: change.nodeId,
        target: record.nodeId,
        basis: 'inferred',
        relevanceScore: similarity.score,
        evidenceRefs: [recordEvidenceId(record.key)]
      });

    }


    if (similarity.effectiveness === FIX_EFFECTIVENESS.EFFECTIVE) {

      for (const pr of record.pullRequests) {

        relationships.push({
          type: 'IMPLEMENTED_IN',
          source: record.nodeId,
          target: pr.nodeId,
          basis: 'explicit',
          evidenceRefs: [recordEvidenceId(record.key)]
        });

      }

    }

  }


  // CAUSED_BY is only emitted when the record contains a written
  // root-cause statement that names the mechanism. A mechanism that is
  // merely mentioned somewhere in the text is not treated as a cause.

  const patternIds = new Set(patterns.map(pattern => pattern.id));

  for (const { record } of matches) {

    if (!record.rootCauseStatement) continue;

    for (const mechanism of detectMechanisms(record.rootCauseStatement)) {

      if (!patternIds.has(mechanism)) continue;

      relationships.push({
        type: 'CAUSED_BY',
        source: record.nodeId,
        target: `mechanism:${mechanism}`,
        basis: 'root-cause-statement',
        statement: record.rootCauseStatement,
        evidenceRefs: [recordEvidenceId(record.key)]
      });

    }

  }


  for (const postmortem of postmortems) {

    for (const key of postmortem.mentionedRecordKeys) {

      relationships.push({
        type: 'DOCUMENTED_IN',
        source: `issue:${key}`,
        target: postmortem.nodeId,
        basis: 'explicit-text-mention',
        evidenceRefs: [
          recordEvidenceId(key),
          documentEvidenceId(postmortem.id)
        ]
      });

    }

  }


  return relationships;

}


/**
 * Builds the compact Overview summary.
 */
function buildSummary({
  findings,
  matches,
  patterns,
  postmortems,
  coverage
}) {

  const riskFindings = findings.filter(
    finding => finding.severity !== 'unknown'
  );

  const highest = [...riskFindings]
    .map(finding => finding.severity)
    .sort(compareSeverity)[0];

  const historicalRisk =
    highest && highest !== 'informational'
      ? highest
      : coverage.complete
        ? 'none-detected'
        : 'unknown';


  const previousIncidents = matches.filter(
    ({ record }) => record.recordType === 'INCIDENT'
  );

  const recurrenceAlerts = findings.filter(
    finding => finding.category === 'recurrence-alert'
  ).length;


  let headline;

  if (recurrenceAlerts > 0) {
    headline = `${recurrenceAlerts} recurring failure pattern(s) from past incidents apply to this change.`;
  } else if (previousIncidents.length > 0) {
    headline = `${previousIncidents.length} previous incident(s) are related to this change.`;
  } else if (matches.length > 0) {
    headline = `${matches.length} relevant historical record(s) found.`;
  } else if (coverage.complete) {
    headline = 'No relevant historical failures were found in the collected context.';
  } else {
    headline = 'Historical analysis is incomplete because some sources were unavailable.';
  }


  return {

    historicalRisk,

    headline,

    recurrenceAlerts,

    previousIncidents: previousIncidents.length,

    unresolvedPreviousIncidents: previousIncidents.filter(
      ({ similarity }) =>
        similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED
    ).length,

    priorFailures: matches.filter(
      ({ record }) => record.recordType === 'PRIOR_FAILURE'
    ).length,

    similarHistoricalIssues: matches.filter(
      ({ record }) => record.recordType === 'HISTORICAL_ISSUE'
    ).length,

    strongMatches: matches.filter(
      ({ similarity }) => similarity.tier === 'strong'
    ).length,

    rootCausePatterns: patterns.length,

    relevantPostmortems: postmortems.length,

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
 * @returns A module result following the shared contract.
 * @throws IncidentMemoryInputError when the snapshot identity is invalid.
 */
export function analyzeIncidentMemory({ snapshot, snapshotId } = {}) {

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

  const ranked = rankRecords(change, extraction.records);

  const relevant = ranked.filter(isRelevantMatch);

  const matches = relevant.slice(0, LIMITS.maxMatches);


  // 5. Root-cause patterns (computed over every relevant record).

  const patterns = detectRootCausePatterns(change, relevant);


  // 6. Postmortems.

  const postmortems = identifyPostmortems(
    snapshot,
    change,
    matches.map(({ record }) => record.key)
  );


  // 7. Evidence, findings and graph overlay.

  const evidence = buildEvidence(matches, postmortems);

  const findings = buildFindings({
    matches,
    patterns,
    postmortems,
    coverage
  });

  const { overlay, unresolvedNodeIds } = buildGraphOverlay({
    graph: snapshot.graph,
    change,
    matches,
    postmortems,
    patterns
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

  limitations.push(
    'Semantic similarity is lexical (shared wording); embedding-based semantic search is not available.'
  );


  // 8. Contract-compliant result.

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
      coverage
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

      previousIncidents: matches
        .filter(({ record }) => record.recordType === 'INCIDENT')
        .map(({ record }) => record.key),

      priorFailures: matches
        .filter(({ record }) => record.recordType === 'PRIOR_FAILURE')
        .map(({ record }) => record.key),

      similarHistoricalIssues: matches
        .filter(({ record }) => record.recordType === 'HISTORICAL_ISSUE')
        .map(({ record }) => record.key),

      rootCausePatterns: patterns,

      postmortems,

      resolutionRelationships: buildResolutionRelationships({
        change,
        matches,
        patterns,
        postmortems
      }),

      sourceCoverage: coverage.sources,

      scoring: {
        weights: SIMILARITY_WEIGHTS,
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
