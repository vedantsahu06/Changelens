/**
 * Verified outcomes from S3 — Knowledge Retention for M2.
 *
 * S3 stores outcomes of mitigation actions that S2 verified with proof and
 * a person signed off. For a new change, M2 ranks those retained outcomes
 * against the change using the same hybrid similarity dimensions it uses
 * for historical records, and reports them with their provenance (source
 * change, verification, sign-off) so they are never mistaken for native
 * Jira history or for proof the outcome applies here.
 *
 * Only outcomes already filtered for the current user's Jira access by
 * the S3 loader reach this service. Proof titles and references are not
 * copied into the M2 response; only the count and kinds are shown.
 */

import {
  buildChangeProfile
} from './record-extraction.service.js';

import {
  scoreRecord,
  getRelevanceTier
} from './similarity.service.js';

import {
  termFrequencies,
  termList,
  tokenize,
  detectMechanisms,
  detectTechnologies,
  getMechanismLabel
} from './text-analysis.service.js';

import {
  RECORD_RELATIONSHIP
} from './record-extraction.service.js';


const MAX_VERIFIED_OUTCOMES = 8;

const STRONG_IMPACT = new Set(['critical', 'high']);


function textOf(outcome) {

  return [
    outcome.sourceIssueSummary,
    outcome.actionTitle,
    outcome.lesson,
    outcome.completionCriteria,
    outcome.expectedEvidence,
    ...(outcome.riskTitles || [])
  ].filter(Boolean).join('\n');

}


function toScoredRecord(outcome) {

  const text = textOf(outcome);

  const mechanisms = [...new Set([
    ...(outcome.mechanisms || []),
    ...detectMechanisms(text)
  ])];

  const technologies = [...new Set([
    ...(outcome.technologies || []),
    ...detectTechnologies(text)
  ])];

  const summary = String(outcome.actionTitle || outcome.sourceIssueSummary || 'Verified outcome');

  return {
    key: outcome.id,
    nodeId: outcome.sourceIssueKey ? `issue:${outcome.sourceIssueKey}` : null,
    recordType: 'VERIFIED_OUTCOME',
    relationship: RECORD_RELATIONSHIP.INFERRED,
    recordClass: 'HISTORICAL',
    timing: 'before-change',
    origins: ['knowledgeRetention'],
    summary,
    issueType: 'verified-outcome',
    status: 'Verified',
    statusCategory: 'done',
    resolution: 'Verified',
    resolvedAt: outcome.verification?.at || null,
    createdAt: outcome.retainedAt || outcome.verification?.at || null,
    priority: null,
    severity: outcome.riskSeverity || null,
    projectKey: null,
    labels: [],
    components: [],
    serviceIds: [],
    linkedIssueKeys: [],
    pullRequests: [],
    rootCauseStatement: null,
    resolutionStatement: outcome.actionTitle || null,
    lessons: outcome.lesson ? [outcome.lesson] : [],
    ageDays: null,
    recent: false,
    highImpact: STRONG_IMPACT.has(outcome.riskSeverity),
    slaBreached: null,
    terms: termFrequencies(termList(text)),
    summaryTerms: termFrequencies(termList(summary)),
    tokens: tokenize(text),
    mechanisms,
    technologies,
    evidenceRef: outcome.evidenceRef || null
  };

}


/**
 * Ranks S3 retained outcomes against the change described by the snapshot.
 *
 * @returns {{ outcomes: Array, ignored: number }}
 */
export function buildVerifiedOutcomeReport({ snapshot, retainedOutcomes = [] }) {

  if (!Array.isArray(retainedOutcomes) || retainedOutcomes.length === 0) {
    return { outcomes: [], ignored: 0 };
  }

  const change = buildChangeProfile(snapshot);

  const scored = [];

  for (const outcome of retainedOutcomes) {

    if (!outcome?.id || !outcome.sourceIssueKey) continue;

    // A change never cites its own retained outcome as history.
    if (change.key && outcome.sourceIssueKey === change.key) continue;

    const record = toScoredRecord(outcome);

    const similarity = scoreRecord(change, record);

    const sharedMechanisms = record.mechanisms.filter(mechanism =>
      change.mechanisms.includes(mechanism)
    );

    // Keep outcomes that are at least moderately relevant or share a
    // failure mechanism with the change. Weak wording-only matches are
    // reported only as an ignored count, so irrelevant knowledge does not
    // crowd the useful ones.
    const relevant =
      similarity.tier !== 'weak' ||
      sharedMechanisms.length > 0;

    if (!relevant) continue;

    const reasons = [
      ...(sharedMechanisms.length > 0
        ? [`Shared failure mechanisms: ${sharedMechanisms.map(getMechanismLabel).join(', ')}`]
        : []),
      ...similarity.reasons
    ];

    scored.push({
      id: outcome.id,
      sourceIssueKey: outcome.sourceIssueKey,
      sourceIssueSummary: outcome.sourceIssueSummary || null,
      actionTitle: outcome.actionTitle || null,
      lesson: outcome.lesson || null,
      completionCriteria: outcome.completionCriteria || null,
      expectedEvidence: outcome.expectedEvidence || null,
      riskTitles: outcome.riskTitles || [],
      riskSeverity: outcome.riskSeverity || null,
      mechanisms: record.mechanisms,
      sharedMechanisms,
      technologies: record.technologies,
      relevanceScore: similarity.score,
      relevanceTier: similarity.tier || getRelevanceTier(similarity.score),
      dimensions: similarity.dimensions,
      reasons,
      cautions: [
        ...similarity.cautions,
        'Retained results are evidence to consider, not proof they apply to this change; confirm the context before reusing them.'
      ],
      provenance: {
        module: 'S3',
        outcomeId: outcome.id,
        sourceIssueKey: outcome.sourceIssueKey,
        retainedAt: outcome.retainedAt || null,
        retainedBy: outcome.retainedBy || null,
        signOff: outcome.signOff || null,
        verification: {
          at: outcome.verification?.at || null,
          by: outcome.verification?.by || null,
          selfVerified: Boolean(outcome.verification?.selfVerified),
          proofCount: (outcome.verification?.proofs || []).length,
          proofKinds: [...new Set((outcome.verification?.proofs || []).map(proof => proof.kind).filter(Boolean))]
        }
      },
      evidenceRef: outcome.evidenceRef || `S3:evidence:outcome:${outcome.id}`
    });

  }

  scored.sort((left, right) =>
    right.relevanceScore - left.relevanceScore ||
    left.sourceIssueKey.localeCompare(right.sourceIssueKey) ||
    String(left.actionTitle || '').localeCompare(String(right.actionTitle || ''))
  );

  return {
    outcomes: scored.slice(0, MAX_VERIFIED_OUTCOMES),
    ignored: Math.max(0, retainedOutcomes.length - scored.length)
  };

}
