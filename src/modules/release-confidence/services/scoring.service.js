/**
 * Readiness score and verdict for M5 — Release Confidence.
 *
 * Score
 *   For each dimension (impact, historical, validation, dependency):
 *
 *     completion = Σ severityWeight × progressCredit / Σ severityWeight
 *
 *   over the dimension's conditions. Progress credit: passed or covered
 *   by completed work 1, work under way 0.25, open or not verified 0. A
 *   dimension without conditions is complete (nothing open was found).
 *
 *     readinessScore = Σ dimensionWeight × completion   (0-100)
 *
 *   The score is a weighted completion measure that ranks how much of the
 *   known work is done. It is not a probability that the release will
 *   succeed, and it never overrides a blocker.
 *
 * Verdict (first match wins)
 *   invalid      the context snapshot failed validation
 *   blocked      at least one blocker
 *   conditional  no blockers, at least one warning
 *   unknown      no blockers or warnings, at least one unverified area
 *   ready        nothing left except advisories and passed checks:
 *                ready for an authorised human to approve
 */

import {
  DIMENSIONS,
  SEVERITY_WEIGHT,
  PROGRESS_CREDIT,
  GATES,
  VERDICTS
} from '../config/release-confidence.config.js';


export function scoreDimensions(conditions) {

  const dimensions = {};

  for (const [id, definition] of Object.entries(DIMENSIONS)) {

    const members = conditions.filter(condition => condition.dimension === id);

    let total = 0;

    let earned = 0;

    for (const condition of members) {

      const weight = SEVERITY_WEIGHT[condition.severity] ?? SEVERITY_WEIGHT.medium;

      total += weight;

      earned += weight * (PROGRESS_CREDIT[condition.progress] ?? 0);

    }

    const completion = total === 0 ? 100 : Math.round((earned / total) * 100);

    const count = gate => members.filter(condition => condition.gate === gate).length;

    dimensions[id] = {
      id,
      label: definition.label,
      description: definition.description,
      weight: definition.weight,
      completion,
      contribution: Math.round((definition.weight * completion) / 100 * 10) / 10,
      conditions: members.length,
      blockers: count('blocker'),
      warnings: count('warning'),
      unknown: count('unknown'),
      advisories: count('advisory'),
      passed: count('passed')
    };

  }

  return dimensions;

}


export function readinessScore(dimensions) {

  const weighted = Object.values(dimensions).reduce(
    (sum, dimension) => sum + dimension.weight * dimension.completion,
    0
  );

  const weights = Object.values(dimensions).reduce((sum, dimension) => sum + dimension.weight, 0);

  return weights === 0 ? 0 : Math.round(weighted / weights);

}


export function countGates(conditions) {

  const counts = Object.fromEntries(GATES.map(gate => [gate, 0]));

  for (const condition of conditions) {
    counts[condition.gate] = (counts[condition.gate] || 0) + 1;
  }

  return counts;

}


export function decideVerdict({ counts, snapshotInvalid = false }) {

  let verdict;

  if (snapshotInvalid) verdict = 'invalid';
  else if (counts.blocker > 0) verdict = 'blocked';
  else if (counts.warning > 0) verdict = 'conditional';
  else if (counts.unknown > 0) verdict = 'unknown';
  else verdict = 'ready';

  return {
    verdict,
    label: VERDICTS[verdict].label,
    description: VERDICTS[verdict].description
  };

}
