/**
 * Historical resolution strategy for M2 — Incident Memory.
 *
 * The architecture places full remediation planning in M4 (Remediation
 * Intelligence), which retrieves historical fixes, ranks them, evaluates
 * their effectiveness, checks compatibility and then chooses:
 *
 *   Mode A — reuse:    a compatible historical fix can be referenced.
 *   Mode B — adapt:    several partial fixes can be combined.
 *   generate:          no applicable fix; a new solution is needed.
 *
 * M2 owns the historical evidence that this decision depends on. This
 * service therefore produces the strategy *classification and references*
 * from history, as structured input for M4. It never writes a new
 * solution itself — generation remains M4's responsibility.
 */

import {
  intersect
} from './text-analysis.service.js';

import {
  FIX_EFFECTIVENESS
} from './similarity.service.js';


/**
 * Explains why a historical fix cannot be reused, or returns null when it
 * is a usable candidate.
 */
function exclusionReason(entry, recurredKeys, supersededKeys) {

  const { record, similarity } = entry;

  if (similarity.effectiveness !== FIX_EFFECTIVENESS.EFFECTIVE) {
    return `fix is ${similarity.effectiveness}`;
  }

  if (recurredKeys.has(record.key)) {
    return 'the problem recurred after this fix';
  }

  if (supersededKeys.has(record.key)) {
    return 'a newer fix superseded this one';
  }

  if (!record.resolutionStatement && record.pullRequests.length === 0) {
    return 'no recorded fix details or implementation';
  }

  if (similarity.dimensions.technology === 0) {
    return 'no shared technology with the change';
  }

  if (!similarity.dimensions.rootCause) {
    return 'no shared failure mechanism with the change';
  }

  if (similarity.tier === 'weak') {
    return 'weak overall relevance';
  }

  return null;

}


function toReference(entry, changeMechanisms) {

  const { record, similarity } = entry;

  return {
    key: record.key,
    summary: record.summary,
    relevanceScore: similarity.score,
    relevanceTier: similarity.tier,
    coveredMechanisms: intersect(record.mechanisms, changeMechanisms),
    fixStatement: record.resolutionStatement,
    resolution: record.resolution,
    pullRequests: record.pullRequests,
    verification: similarity.verification,
    evidenceRef: `M2:evidence:issue:${record.key}`
  };

}


export function buildResolutionStrategy({
  change,
  matches,
  recurrences
}) {

  const recurredKeys = new Set(recurrences.map(item => item.earlierKey));

  const supersededKeys = new Set(
    recurrences
      .filter(item => item.laterEffectiveness === FIX_EFFECTIVENESS.EFFECTIVE)
      .map(item => item.earlierKey)
  );


  // Mechanisms of the change that history has something to say about.

  const historicalMechanisms = change.mechanisms.filter(mechanism =>
    matches.some(({ record }) => record.mechanisms.includes(mechanism))
  );


  const candidates = [];

  const excluded = [];

  for (const entry of matches) {

    const reason = exclusionReason(entry, recurredKeys, supersededKeys);

    if (reason) {

      excluded.push({ key: entry.record.key, reason });

      continue;

    }

    candidates.push(entry);

  }


  const covers = entry =>
    intersect(entry.record.mechanisms, historicalMechanisms);


  // Mode A — a single strong fix that covers every historical mechanism.

  const reusable = candidates.find(entry =>
    entry.similarity.tier === 'strong' &&
    historicalMechanisms.length > 0 &&
    covers(entry).length === historicalMechanisms.length
  );

  // Recurrences show that a fix for the same mechanism did not hold.

  function recurrenceCautions(references) {

    const covered = new Set(
      references.flatMap(reference => reference.coveredMechanisms)
    );

    return recurrences
      .filter(item => item.sharedMechanisms.some(mechanism => covered.has(mechanism)))
      .map(item =>
        `${item.laterKey} recurred after the fix for ${item.earlierKey} (${item.sharedMechanisms.join(', ')}); confirm the referenced fix also addresses why it returned.`
      );

  }


  if (reusable) {

    const references = [toReference(reusable, change.mechanisms)];

    return {
      mode: 'reuse',
      cautions: recurrenceCautions(references),
      rationale: `${reusable.record.key} was resolved effectively, is strongly similar, and covers every failure mechanism this change shares with history.`,
      references,
      uncoveredMechanisms: [],
      excludedCandidates: excluded,
      note: 'Reference input for M4 Remediation Intelligence. M2 does not generate new solutions.'
    };

  }


  // Mode B — greedily combine fixes until no more mechanisms are covered.

  const remaining = new Set(historicalMechanisms);

  const selected = [];

  const pool = [...candidates];

  while (remaining.size > 0) {

    let best = null;

    let bestGain = 0;

    for (const entry of pool) {

      const gain = covers(entry).filter(mechanism => remaining.has(mechanism)).length;

      if (
        gain > bestGain ||
        (gain === bestGain && gain > 0 && entry.similarity.score > best.similarity.score)
      ) {
        best = entry;
        bestGain = gain;
      }

    }

    if (!best || bestGain === 0) break;

    selected.push(best);

    pool.splice(pool.indexOf(best), 1);

    for (const mechanism of covers(best)) {
      remaining.delete(mechanism);
    }

  }


  if (selected.length > 0) {

    const references = selected.map(entry => toReference(entry, change.mechanisms));

    return {
      mode: 'adapt',
      cautions: recurrenceCautions(references),
      rationale: `No single historical fix covers this change. ${selected.length} effective fix(es) cover part of the shared failure mechanisms and can be adapted.`,
      references,
      uncoveredMechanisms: Array.from(remaining),
      excludedCandidates: excluded,
      note: 'Reference input for M4 Remediation Intelligence. M2 does not generate new solutions.'
    };

  }


  return {
    mode: 'generate',
    cautions: [],
    rationale: matches.length === 0
      ? 'No past failures were found for this kind of change, so there is no previous fix to reuse.'
      : historicalMechanisms.length === 0
        ? 'Past records do not share a failure mechanism with this change, so no previous fix applies.'
        : 'No effective, compatible previous fix with recorded details was found.',
    references: [],
    uncoveredMechanisms: historicalMechanisms,
    excludedCandidates: excluded,
    note: 'No previous fix applies. Any remediation needs to be designed for this change (M4 Remediation Intelligence).'
  };

}
