/**
 * Root-cause pattern detection for M2 — Incident Memory.
 *
 * A root-cause pattern is a failure mechanism (for example "Timeouts" or
 * "Duplicate processing") that appears in two or more relevant historical
 * records. When the same mechanism also appears in the change under
 * review, the pattern becomes a recurrence alert.
 *
 * Mechanisms are detected from recorded wording, so every pattern is an
 * inference that engineers should confirm. Explicitly written root-cause
 * statements are attached as supporting evidence when they exist.
 */

import {
  getMechanismLabel,
  detectMechanisms
} from './text-analysis.service.js';

import {
  FIX_EFFECTIVENESS
} from './similarity.service.js';

import {
  RECORD_RELATIONSHIP
} from './record-extraction.service.js';


// A mechanism must appear in at least this many records to be a pattern.
export const MIN_PATTERN_OCCURRENCES = 2;


/**
 * Returns true when a ranked record is relevant enough to contribute to
 * pattern detection: it is explicitly connected to the change, or its
 * inferred similarity is at least moderate.
 */
export function isRelevantMatch(entry) {

  return (
    entry.record.relationship !== RECORD_RELATIONSHIP.INFERRED ||
    entry.similarity.tier !== 'weak'
  );

}


export function detectRootCausePatterns(change, rankedRecords) {

  const byMechanism = new Map();

  for (const entry of rankedRecords) {

    if (!isRelevantMatch(entry)) {
      continue;
    }

    for (const mechanism of entry.record.mechanisms) {

      const list = byMechanism.get(mechanism) || [];

      list.push(entry);

      byMechanism.set(mechanism, list);

    }

  }


  const changeMechanisms = new Set(change.mechanisms);

  const patterns = [];


  for (const [mechanism, entries] of byMechanism.entries()) {

    if (entries.length < MIN_PATTERN_OCCURRENCES) {
      continue;
    }

    const count = effectiveness =>
      entries.filter(
        entry => entry.similarity.effectiveness === effectiveness
      ).length;

    patterns.push({

      id: mechanism,

      label: getMechanismLabel(mechanism),

      occurrences: entries.length,

      recordKeys: entries.map(entry => entry.record.key),

      incidentKeys: entries
        .filter(entry => entry.record.recordType === 'INCIDENT')
        .map(entry => entry.record.key),

      presentInChange: changeMechanisms.has(mechanism),

      unresolvedRecords: count(FIX_EFFECTIVENESS.UNRESOLVED),

      effectiveFixes: count(FIX_EFFECTIVENESS.EFFECTIVE),

      ineffectiveFixes: count(FIX_EFFECTIVENESS.INEFFECTIVE),

      // Only written root-cause statements that name this mechanism
      // count as supporting evidence for it.
      rootCauseStatements: entries
        .filter(entry =>
          entry.record.rootCauseStatement &&
          detectMechanisms(entry.record.rootCauseStatement).includes(mechanism)
        )
        .slice(0, 3)
        .map(entry => ({
          key: entry.record.key,
          statement: entry.record.rootCauseStatement
        })),

      detection: 'inferred-from-text'

    });

  }


  // Recurrence alerts first, then patterns backed by written root causes,
  // then the most frequent patterns.

  return patterns.sort((a, b) =>
    Number(b.presentInChange) - Number(a.presentInChange) ||
    b.rootCauseStatements.length - a.rootCauseStatements.length ||
    b.occurrences - a.occurrences ||
    a.id.localeCompare(b.id)
  );

}
