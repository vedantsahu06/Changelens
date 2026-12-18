/**
 * Historical fix evaluation for M4 — Remediation Intelligence.
 *
 * M2 already classifies whether a previous fix can be reused, adapted or
 * whether none applies (its "resolution strategy"), and lists the
 * candidates it excluded with a reason. M4 builds on that classification:
 * it ranks every past fix by how compatible it is with the current
 * change, explains the score, and separates fixes worth starting from and
 * approaches that history shows did not hold.
 *
 * Compatibility (0..1) is a weighted, explainable score:
 *
 *   35%  relevance      M2's relevance score for the record
 *   25%  coverage       share of the change's failure mechanisms it covers
 *   20%  verification   merged implementation > linked PR > written fix
 *   20%  technology     M2's technology overlap with the change
 *
 * A fix after which the problem recurred, or that a newer fix superseded,
 * loses 0.3. The score ranks fixes; it is not a probability of success.
 */

import {
  detectMechanisms,
  getMechanismLabel
} from '../../incident-memory/index.js';

import {
  LIMITS
} from '../config/remediation.config.js';


const WEIGHTS = Object.freeze({
  relevance: 0.35,
  coverage: 0.25,
  verification: 0.2,
  technology: 0.2,
  recurrencePenalty: 0.3
});


const VERDICT_ORDER = [
  'recommended',
  'usable-with-care',
  'insufficient-detail',
  'not-applicable',
  'avoid'
];


function round(value) {

  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

}


function unique(values) {

  return [...new Set(values.filter(Boolean))];

}


/**
 * The failure mechanisms M4 must address for this change, most important
 * first. They come from M2's prevention checks (which also include
 * mechanisms only named in past root causes), recurring patterns present
 * in the change, and the mechanisms the historical fix strategy covers or
 * leaves uncovered.
 */
export function resolveTargetMechanisms(m2) {

  const data = m2?.data || {};

  const strategy = data.resolutionStrategy || {};

  return unique([
    ...(data.preventionChecks || []).map(check => check.mechanism),
    ...(data.rootCausePatterns || [])
      .filter(pattern => pattern.presentInChange)
      .map(pattern => pattern.id),
    ...(strategy.references || []).flatMap(reference => reference.coveredMechanisms || []),
    ...(strategy.uncoveredMechanisms || []),
    // Mechanisms covered by S3 retained verified outcomes also belong to
    // the change's remediation targets.
    ...(data.verifiedOutcomes || []).flatMap(outcome => outcome.mechanisms || [])
  ]);

}


/**
 * M2's fix references with their coverage completed by M4's evaluation
 * (mechanisms named in the fix statement count as covered), and the
 * mechanisms that remain uncovered after that.
 */
export function resolveFixCoverage(strategy, historical) {

  const fixesByKey = new Map((historical?.fixes || []).map(fix => [fix.key, fix]));

  const references = (strategy?.references || []).map(reference => ({
    ...reference,
    coveredMechanisms: unique([
      ...(reference.coveredMechanisms || []),
      ...(fixesByKey.get(reference.key)?.sharedMechanisms || [])
    ])
  }));

  const covered = new Set(references.flatMap(reference => reference.coveredMechanisms));

  return {
    references,
    uncoveredMechanisms: (strategy?.uncoveredMechanisms || []).filter(mechanism => !covered.has(mechanism))
  };

}


function verificationOf(match) {

  if (match.verification?.mergedImplementation) {
    return { level: 'merged-implementation', score: 1 };
  }

  if (match.verification?.implementationLinked || (match.pullRequests || []).length > 0) {
    return { level: 'linked-implementation', score: 0.6 };
  }

  if (match.fixStatement) {
    return { level: 'recorded-fix', score: 0.5 };
  }

  return { level: 'none', score: 0 };

}


const VERIFICATION_WORDING = {
  'merged-implementation': 'merged implementation linked',
  'linked-implementation': 'implementation linked but not confirmed merged',
  'recorded-fix': 'fix described in the record',
  none: 'no fix details recorded'
};


/**
 * Ranks the previous fixes recorded in M2's historical matches.
 *
 * @returns {{ fixes: Array, avoid: Array, targetMechanisms: string[] }}
 */
export function evaluateHistoricalFixes(m2) {

  const data = m2?.data || {};

  const strategy = data.resolutionStrategy || {};

  const targetMechanisms = resolveTargetMechanisms(m2);

  const targets = new Set(targetMechanisms);

  const referenced = new Set((strategy.references || []).map(reference => reference.key));

  const excluded = new Map(
    (strategy.excludedCandidates || []).map(item => [item.key, item.reason])
  );


  const fixes = [];

  for (const match of data.historicalMatches || []) {

    // Only records that existed before the change can hold a previous fix,
    // and only resolved records have one.
    if ((match.recordClass || 'HISTORICAL') !== 'HISTORICAL') continue;

    if (!match.fixEffectiveness || match.fixEffectiveness === 'unresolved') continue;

    // A fix also covers the mechanisms its own fix statement names: "added
    // an idempotency key" covers duplicate processing even when the
    // record's summary only talks about a retry timeout.
    const fixMechanisms = match.fixStatement ? detectMechanisms(match.fixStatement) : [];

    const sharedMechanisms = unique([...(match.mechanisms || []), ...fixMechanisms])
      .filter(mechanism => targets.has(mechanism));

    const coverage = targets.size > 0 ? sharedMechanisms.length / targets.size : 0;

    const verification = verificationOf(match);

    const relevance = Number(match.relevanceScore) || 0;

    const technology = Number(match.dimensions?.technology) || 0;

    const exclusion = excluded.get(match.key) || null;

    const recurred = Boolean(exclusion && /recurred|superseded/i.test(exclusion));

    const compatibility = round(
      WEIGHTS.relevance * relevance +
      WEIGHTS.coverage * coverage +
      WEIGHTS.verification * verification.score +
      WEIGHTS.technology * technology -
      (recurred ? WEIGHTS.recurrencePenalty : 0)
    );


    let verdict;

    if (match.fixEffectiveness === 'ineffective' || recurred) {
      verdict = 'avoid';
    } else if (match.fixEffectiveness !== 'effective') {
      // Duplicates and unknown outcomes carry no usable fix.
      verdict = 'insufficient-detail';
    } else if (referenced.has(match.key)) {
      verdict = 'recommended';
    } else if (sharedMechanisms.length === 0) {
      verdict = 'not-applicable';
    } else if (verification.score === 0) {
      verdict = 'insufficient-detail';
    } else {
      verdict = 'usable-with-care';
    }


    const reasons = [
      `Relevance ${relevance.toFixed(2)} (${match.relevanceTier || 'unranked'})`,
      sharedMechanisms.length > 0
        ? `Covers ${sharedMechanisms.map(getMechanismLabel).join(', ').toLowerCase()}`
        : 'Shares no failure mechanism this change needs to address',
      `Verification: ${VERIFICATION_WORDING[verification.level]}`,
      technology > 0
        ? `Shared technology (${technology.toFixed(2)})`
        : 'No shared technology detected'
    ];

    const cautions = [];

    if (exclusion) {
      cautions.push(`Not selected by Incident Memory: ${exclusion}.`);
    }

    if (match.relationship === 'INFERRED') {
      cautions.push(`${match.key} is similar by content but not linked to this change in Jira.`);
    }


    fixes.push({
      key: match.key,
      summary: match.summary || null,
      recordType: match.recordType || null,
      relationship: match.relationship || null,
      fixEffectiveness: match.fixEffectiveness,
      fixStatement: match.fixStatement || null,
      resolution: match.resolution || null,
      pullRequests: (match.pullRequests || []).map(pullRequest => ({
        id: pullRequest.id || null,
        title: pullRequest.title || null,
        status: pullRequest.status || null,
        url: pullRequest.url || null
      })),
      sharedMechanisms,
      coverage: round(coverage),
      verificationLevel: verification.level,
      technologyOverlap: round(technology),
      relevanceScore: relevance,
      compatibility,
      verdict,
      reasons,
      cautions,
      lessons: match.lessons || [],
      evidenceRef: match.evidenceRef || `M2:evidence:issue:${match.key}`,
      nodeId: match.nodeId || `issue:${match.key}`
    });

  }


  fixes.sort((left, right) =>
    VERDICT_ORDER.indexOf(left.verdict) - VERDICT_ORDER.indexOf(right.verdict) ||
    right.compatibility - left.compatibility ||
    left.key.localeCompare(right.key)
  );


  // Approaches history shows did not hold. Engineers should not rely on
  // them alone, even though they look similar.

  const avoid = fixes
    .filter(fix => fix.verdict === 'avoid')
    .map(fix => {

      const exclusion = excluded.get(fix.key);

      const reason = fix.fixEffectiveness === 'ineffective'
        ? `${fix.key} was closed without an effective fix`
        : exclusion
          ? `${fix.key}: ${exclusion}`
          : `${fix.key} did not hold`;

      return {
        key: fix.key,
        summary: fix.summary,
        reason,
        guidance: `Do not rely on the approach used for ${fix.key} alone; find out why it did not hold before reusing any part of it.`,
        evidenceRef: fix.evidenceRef
      };

    });


  return {
    fixes: fixes.slice(0, LIMITS.maxHistoricalFixes),
    avoid,
    targetMechanisms,
    totalEvaluated: fixes.length
  };

}
