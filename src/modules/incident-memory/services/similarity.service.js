/**
 * Hybrid similarity engine for M2 — Incident Memory.
 *
 * The specification states that semantic matching alone is insufficient,
 * because two issues can sound alike while having different root causes.
 * Each historical record is therefore compared with the change on several
 * independent dimensions:
 *
 *   semantic    – TF-IDF cosine similarity over canonical words and word
 *                 pairs, with synonym normalisation. This is lexical
 *                 similarity; embedding-based semantic search is not
 *                 available in the current stack.
 *   graph       – structural proximity in the M0 context graph
 *   rootCause   – shared failure mechanisms
 *   technology  – shared technologies
 *   metadata    – shared labels and components
 *
 * Solution effectiveness is evaluated separately and used to prioritise
 * records with documented successful resolutions.
 *
 * The resulting score is a relevance ranking aid. It is NOT a probability
 * and it does NOT prove causality.
 */

import {
  SIMILARITY_WEIGHTS,
  RELEVANCE_TIERS,
  RESOLUTION_EFFECTIVENESS
} from '../config/incident-memory.config.js';

import {
  setSimilarity,
  tfidfCosine,
  intersect,
  getMechanismLabel
} from './text-analysis.service.js';

import {
  RECORD_RELATIONSHIP
} from './record-extraction.service.js';


export const FIX_EFFECTIVENESS = Object.freeze({

  EFFECTIVE: 'effective',

  INEFFECTIVE: 'ineffective',

  DUPLICATE: 'duplicate',

  UNRESOLVED: 'unresolved',

  UNKNOWN: 'unknown'

});


const EFFECTIVENESS_PRIORITY = {
  [FIX_EFFECTIVENESS.EFFECTIVE]: 4,
  [FIX_EFFECTIVENESS.UNKNOWN]: 3,
  [FIX_EFFECTIVENESS.UNRESOLVED]: 2,
  [FIX_EFFECTIVENESS.INEFFECTIVE]: 1,
  [FIX_EFFECTIVENESS.DUPLICATE]: 0
};


const RELATIONSHIP_PRIORITY = {
  [RECORD_RELATIONSHIP.EXPLICIT_LINK]: 3,
  [RECORD_RELATIONSHIP.TRAVERSED]: 2,
  [RECORD_RELATIONSHIP.INFERRED]: 1
};


function round(value) {

  return value === null
    ? null
    : Math.round(value * 1000) / 1000;

}


/**
 * Classifies how effective the historical resolution was, based only on
 * the recorded Jira status and resolution.
 */
export function classifyFixEffectiveness(record) {

  if (record.statusCategory && record.statusCategory !== 'done') {
    return FIX_EFFECTIVENESS.UNRESOLVED;
  }

  const resolution =
    String(record.resolution || '')
      .trim()
      .toLowerCase()
      .replace(/[’`]/g, "'");

  if (!resolution) {
    return FIX_EFFECTIVENESS.UNKNOWN;
  }

  for (const [classification, names] of Object.entries(
    RESOLUTION_EFFECTIVENESS
  )) {

    if (names.includes(resolution)) {
      return classification;
    }

  }

  return FIX_EFFECTIVENESS.UNKNOWN;

}


/**
 * Describes the implementation / verification evidence attached to a
 * record (currently pull requests collected by M0).
 */
function describeVerification(record) {

  const pullRequests = record.pullRequests || [];

  return {

    implementationLinked: pullRequests.length > 0,

    mergedImplementation: pullRequests.some(pr =>
      /merged/i.test(String(pr.status || ''))
    ),

    pullRequestCount: pullRequests.length

  };

}


/**
 * Structural proximity between the change and a record.
 */
function graphSimilarity(change, record, reasons) {

  if (record.relationship === RECORD_RELATIONSHIP.EXPLICIT_LINK) {
    reasons.push('Explicitly linked to the change in Jira');
    return 1;
  }

  if (record.relationship === RECORD_RELATIONSHIP.TRAVERSED) {
    reasons.push('Reached through the dependency chain of the change');
    return 0.75;
  }

  let score = 0;


  const sharedServices = intersect(record.serviceIds, change.serviceIds);

  if (sharedServices.length > 0) {

    reasons.push(
      `Affects ${sharedServices.length} service(s) associated with the change`
    );

    score = Math.max(score, 0.6);

  }


  const linkedToContext = record.linkedIssueKeys.filter(key =>
    change.connectedKeys.has(key)
  );

  if (linkedToContext.length > 0) {

    reasons.push(
      `Linked to connected work: ${linkedToContext.slice(0, 3).join(', ')}`
    );

    score = Math.max(score, 0.6);

  }


  const sharedComponents = intersect(record.components, change.components);

  if (sharedComponents.length > 0) {

    reasons.push(
      `Shares component(s): ${sharedComponents.join(', ')}`
    );

    score = Math.max(score, 0.4);

  }


  // A code-level historical comparison (Bitbucket PR files/symbols) is
  // stronger evidence than wording similarity alone, but it is still an
  // inferred relationship, never an explicit Jira link.
  if (change.codeHistoricalIssueKeys?.has(record.key)) {
    reasons.push(
      'Historical Bitbucket code comparison connects this record to the change'
    );
    score = Math.max(score, 0.65);
  }


  return score;

}


/**
 * Builds an inverse-document-frequency function over the change and all
 * historical records. Words that appear in almost every record (such as
 * the product name) count less than distinctive words.
 */
export function buildIdf(documents) {

  const documentFrequency = new Map();

  for (const terms of documents) {

    for (const term of terms.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
    }

  }

  const total = documents.length;

  return term =>
    Math.log((total + 1) / ((documentFrequency.get(term) || 0) + 1)) + 1;

}


const UNIFORM_IDF = () => 1;


/**
 * Wording similarity. The best of whole-text and summary-only TF-IDF
 * cosine is used so that long descriptions do not dilute a near-identical
 * summary.
 */
function semanticSimilarity(change, record, reasons, idf) {

  const whole = tfidfCosine(
    change.terms || new Map(),
    record.terms || new Map(),
    idf
  );

  const summary = tfidfCosine(
    change.summaryTerms || new Map(),
    record.summaryTerms || new Map(),
    idf
  );

  const score = Math.max(whole ?? 0, summary ?? 0);

  if (whole === null && summary === null) {
    return null;
  }

  const sharedTerms = intersect(change.tokens, record.tokens).slice(0, 6);

  if (sharedTerms.length > 0) {
    reasons.push(`Shared wording: ${sharedTerms.join(', ')}`);
  }

  return score;

}


function rootCauseSimilarity(change, record, reasons) {

  const score = setSimilarity(change.mechanisms, record.mechanisms);

  const shared = intersect(change.mechanisms, record.mechanisms);

  if (shared.length > 0) {

    reasons.push(
      `Shared failure mechanisms: ${shared.map(getMechanismLabel).join(', ')}`
    );

  }

  return score;

}


function technologySimilarity(change, record, reasons) {

  // Technologies are rarely written down. When either side mentions
  // none, compatibility is unknown (null), not a mismatch (0).

  if (
    change.technologies.length === 0 ||
    record.technologies.length === 0
  ) {
    return null;
  }

  const score = setSimilarity(change.technologies, record.technologies);

  const shared = intersect(change.technologies, record.technologies);

  if (shared.length > 0) {
    reasons.push(`Shared technologies: ${shared.join(', ')}`);
  }

  return score;

}


function metadataSimilarity(change, record, reasons) {

  const labelScore = setSimilarity(change.labels, record.labels);

  const componentScore = setSimilarity(change.components, record.components);

  const available = [labelScore, componentScore].filter(
    score => score !== null
  );

  const sharedLabels = intersect(change.labels, record.labels);

  if (sharedLabels.length > 0) {
    reasons.push(`Shared labels: ${sharedLabels.join(', ')}`);
  }

  if (available.length === 0) {
    return null;
  }

  return available.reduce((sum, score) => sum + score, 0) / available.length;

}


/**
 * Combines the available dimensions into a single weighted score.
 * Dimensions that could not be evaluated (null) are excluded.
 */
export function combineDimensions(dimensions, weights = SIMILARITY_WEIGHTS) {

  let weighted = 0;

  let totalWeight = 0;

  for (const [dimension, weight] of Object.entries(weights)) {

    const value = dimensions[dimension];

    if (value === null || value === undefined) {
      continue;
    }

    weighted += value * weight;

    totalWeight += weight;

  }

  return totalWeight > 0 ? weighted / totalWeight : 0;

}


/**
 * Validates caller-supplied weights (used for calibration). Returns the
 * default weights when the input is not a valid weight set.
 */
export function resolveWeights(weights) {

  if (!weights || typeof weights !== 'object') {
    return SIMILARITY_WEIGHTS;
  }

  const resolved = {};

  let total = 0;

  for (const dimension of Object.keys(SIMILARITY_WEIGHTS)) {

    const value = weights[dimension];

    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return SIMILARITY_WEIGHTS;
    }

    resolved[dimension] = value;

    total += value;

  }

  return total > 0 ? Object.freeze(resolved) : SIMILARITY_WEIGHTS;

}


export function getRelevanceTier(score) {

  if (score >= RELEVANCE_TIERS.strong) return 'strong';

  if (score >= RELEVANCE_TIERS.moderate) return 'moderate';

  return 'weak';

}


/**
 * Scores one historical record against the change profile.
 */
export function scoreRecord(
  change,
  record,
  idf = UNIFORM_IDF,
  weights = SIMILARITY_WEIGHTS
) {

  const reasons = [];

  const dimensions = {

    semantic: semanticSimilarity(change, record, reasons, idf),

    graph: graphSimilarity(change, record, reasons),

    rootCause: rootCauseSimilarity(change, record, reasons),

    technology: technologySimilarity(change, record, reasons),

    metadata: metadataSimilarity(change, record, reasons)

  };

  const score = combineDimensions(dimensions, weights);

  const cautions = [];


  // Guard against "sounds similar" matches without a shared mechanism
  // or a structural connection.

  if (
    (dimensions.semantic ?? 0) >= 0.3 &&
    !dimensions.rootCause &&
    !dimensions.graph
  ) {

    cautions.push(
      'Similar wording only: no shared failure mechanism or structural connection was established.'
    );

  }


  if (record.relationship === RECORD_RELATIONSHIP.INFERRED) {

    cautions.push(
      'Not linked in Jira: relevance is inferred and does not prove causality.'
    );

  }


  // Context that matters to engineers but is not part of the score.

  if (record.highImpact) {
    reasons.push(
      `High-impact record (${[
        record.priority ? `priority ${record.priority}` : null,
        record.severity ? `severity ${record.severity}` : null
      ].filter(Boolean).join(', ') || 'impact recorded'})`
    );
  }

  if (record.slaBreached === true) {
    reasons.push('Breached its service-level agreement');
  }

  if (record.recent) {
    reasons.push(
      record.ageDays === 0
        ? 'Recent: created today'
        : `Recent: created ${record.ageDays} ${record.ageDays === 1 ? 'day' : 'days'} ago`
    );
  }


  return {

    score: round(score),

    tier: getRelevanceTier(score),

    dimensions: Object.fromEntries(
      Object.entries(dimensions).map(([key, value]) => [key, round(value)])
    ),

    reasons,

    cautions,

    effectiveness: classifyFixEffectiveness(record),

    verification: describeVerification(record)

  };

}


/**
 * Scores and ranks every historical record.
 *
 * Ordering: relevance score, then documented fix effectiveness, then
 * relationship strength, then key (for deterministic output).
 */
export function rankRecords(
  change,
  records,
  weights = SIMILARITY_WEIGHTS
) {

  const idf = buildIdf([
    change.terms || new Map(),
    ...records.map(record => record.terms || new Map())
  ]);

  return records
    .map(record => ({
      record,
      similarity: scoreRecord(change, record, idf, weights)
    }))
    .sort((a, b) =>
      b.similarity.score - a.similarity.score ||
      EFFECTIVENESS_PRIORITY[b.similarity.effectiveness] -
        EFFECTIVENESS_PRIORITY[a.similarity.effectiveness] ||
      RELATIONSHIP_PRIORITY[b.record.relationship] -
        RELATIONSHIP_PRIORITY[a.record.relationship] ||
      a.record.key.localeCompare(b.record.key)
    );

}
