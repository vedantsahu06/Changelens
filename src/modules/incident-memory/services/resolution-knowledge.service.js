/**
 * Resolution Knowledge Graph for M2 — Incident Memory.
 *
 * The PLAT-30 design proposes a logical graph of problem-solving
 * relationships, maintained alongside (not inside) the M0 context graph:
 *
 *   SIMILAR_TO      two issues share relevant characteristics
 *   CAUSED_BY       issue is linked to an identified root cause
 *   RESOLVED_BY     issue was addressed by a particular solution
 *   IMPLEMENTED_IN  solution corresponds to a pull request
 *   VERIFIED_BY     solution has supporting test or review evidence
 *   FAILED_WITH     a previous attempted solution was unsuccessful
 *   SUPERSEDES      a newer solution replaces an older approach
 *   ADAPTED_FROM    a new solution derives from historical fixes
 *   DOCUMENTED_IN   solution or problem is described in documentation
 *   RECURRED_AFTER  problem reappeared after a particular fix
 *
 * Every relationship states its "basis" so that consumers can tell
 * recorded facts from inferences. Logical node identifiers use their own
 * prefixes (resolution:, mechanism:, strategy:) and never collide with
 * M0 graph identifiers.
 */

import {
  detectMechanisms,
  intersect,
  getMechanismLabel
} from './text-analysis.service.js';

import {
  RECORD_RELATIONSHIP,
  parseTime
} from './record-extraction.service.js';

import {
  FIX_EFFECTIVENESS
} from './similarity.service.js';


function recordRef(key) {

  return `M2:evidence:issue:${key}`;

}


function documentRef(id) {

  return `M2:evidence:document:${id}`;

}


export function resolutionNodeId(key) {

  return `resolution:${key}`;

}


/**
 * Returns true when two records are connected structurally: they share a
 * service or component, or one is explicitly linked to the other.
 */
function structurallyConnected(a, b) {

  return (
    intersect(a.serviceIds, b.serviceIds).length > 0 ||
    intersect(a.components, b.components).length > 0 ||
    a.linkedIssueKeys.includes(b.key) ||
    b.linkedIssueKeys.includes(a.key)
  );

}


/**
 * Detects problems that reappeared after an earlier fix.
 *
 * Record B "recurred after" record A when:
 *   - A was resolved effectively and has a resolution date,
 *   - B was created after A was resolved,
 *   - they share at least one failure mechanism, and
 *   - they are structurally connected (service, component or link).
 *
 * This is an inference from chronology and wording, and is labelled so.
 */
export function detectRecurrences(matches) {

  const recurrences = [];

  for (const earlier of matches) {

    if (earlier.similarity.effectiveness !== FIX_EFFECTIVENESS.EFFECTIVE) {
      continue;
    }

    const resolvedAt = parseTime(earlier.record.resolvedAt);

    if (resolvedAt === null) continue;

    for (const later of matches) {

      if (later.record.key === earlier.record.key) continue;

      const createdAt = parseTime(later.record.createdAt);

      if (createdAt === null || createdAt <= resolvedAt) continue;

      const sharedMechanisms = intersect(
        earlier.record.mechanisms,
        later.record.mechanisms
      );

      if (sharedMechanisms.length === 0) continue;

      if (!structurallyConnected(earlier.record, later.record)) continue;

      recurrences.push({
        laterKey: later.record.key,
        earlierKey: earlier.record.key,
        sharedMechanisms,
        earlierResolvedAt: earlier.record.resolvedAt,
        laterCreatedAt: later.record.createdAt,
        laterEffectiveness: later.similarity.effectiveness
      });

    }

  }

  return recurrences;

}


/**
 * Builds the logical Resolution Knowledge Graph for the analysis.
 */
export function buildResolutionKnowledge({
  change,
  matches,
  patterns,
  postmortems,
  recurrences,
  strategy
}) {

  const nodes = new Map();

  const relationships = [];

  const relationshipIds = new Set();


  function addNode(id, type, label, data = {}) {

    if (!nodes.has(id)) {
      nodes.set(id, { id, type, label, ...data });
    }

  }


  function relate(type, source, target, basis, evidenceRefs, extra = {}) {

    if (!source || !target) return;

    const id = `${type}|${source}|${target}`;

    if (relationshipIds.has(id)) return;

    relationshipIds.add(id);

    relationships.push({
      id,
      type,
      source,
      target,
      basis,
      evidenceRefs,
      ...extra
    });

  }


  const recurredFixes = new Set(
    recurrences.map(item => item.earlierKey)
  );


  for (const { record, similarity } of matches) {

    const ref = [recordRef(record.key)];

    const resolutionId = resolutionNodeId(record.key);


    // SIMILAR_TO — inferred matches only. Explicit links already exist
    // in the M0 graph and must not be restated as similarity.

    if (record.relationship === RECORD_RELATIONSHIP.INFERRED) {

      relate('SIMILAR_TO', change.nodeId, record.nodeId, 'inferred', ref, {
        relevanceScore: similarity.score
      });

    }


    // RESOLVED_BY — a recorded, effective resolution.

    if (similarity.effectiveness === FIX_EFFECTIVENESS.EFFECTIVE) {

      addNode(resolutionId, 'RESOLUTION', `Resolution of ${record.key}`, {
        recordKey: record.key,
        resolution: record.resolution,
        statement: record.resolutionStatement,
        resolvedAt: record.resolvedAt
      });

      relate(
        'RESOLVED_BY',
        record.nodeId,
        resolutionId,
        record.resolutionStatement ? 'resolution-statement' : 'recorded-resolution',
        ref,
        { statement: record.resolutionStatement }
      );


      // IMPLEMENTED_IN — pull requests linked to the resolved record.

      for (const pr of record.pullRequests) {

        relate('IMPLEMENTED_IN', resolutionId, pr.nodeId, 'linked-pull-request', ref);


        // VERIFIED_BY — a merged pull request is review evidence.

        if (/merged/i.test(String(pr.status || ''))) {
          relate('VERIFIED_BY', resolutionId, pr.nodeId, 'merged-pull-request', ref);
        }

      }


      // VERIFIED_BY — linked verification work (tests, safeguards).

      for (const work of change.verificationWork || []) {

        if (
          record.linkedIssueKeys.includes(work.key) &&
          work.statusCategory === 'done'
        ) {
          relate('VERIFIED_BY', resolutionId, work.nodeId, 'linked-verification-work', ref);
        }

      }

    }


    // FAILED_WITH — the recorded fix did not work.

    if (similarity.effectiveness === FIX_EFFECTIVENESS.INEFFECTIVE) {

      addNode(resolutionId, 'RESOLUTION', `Attempted resolution of ${record.key}`, {
        recordKey: record.key,
        resolution: record.resolution,
        statement: record.resolutionStatement
      });

      relate('FAILED_WITH', record.nodeId, resolutionId, 'recorded-resolution', ref, {
        resolution: record.resolution
      });

    }

    if (recurredFixes.has(record.key)) {

      relate('FAILED_WITH', record.nodeId, resolutionId, 'recurrence-after-fix', ref);

    }


    // CAUSED_BY — only when a written root-cause statement names the
    // mechanism. Mentioning a mechanism is not treated as a cause.

    if (record.rootCauseStatement) {

      for (const mechanism of detectMechanisms(record.rootCauseStatement)) {

        const mechanismId = `mechanism:${mechanism}`;

        addNode(mechanismId, 'FAILURE_MECHANISM', getMechanismLabel(mechanism));

        relate('CAUSED_BY', record.nodeId, mechanismId, 'root-cause-statement', ref, {
          statement: record.rootCauseStatement
        });

      }

    }

  }


  // Recurring patterns give mechanism nodes context even without a
  // written root cause.

  for (const pattern of patterns) {

    addNode(`mechanism:${pattern.id}`, 'FAILURE_MECHANISM', pattern.label, {
      occurrences: pattern.occurrences
    });

  }


  // RECURRED_AFTER and SUPERSEDES.

  for (const recurrence of recurrences) {

    const refs = [
      recordRef(recurrence.laterKey),
      recordRef(recurrence.earlierKey)
    ];

    relate(
      'RECURRED_AFTER',
      `issue:${recurrence.laterKey}`,
      resolutionNodeId(recurrence.earlierKey),
      'inferred-chronology',
      refs,
      { sharedMechanisms: recurrence.sharedMechanisms }
    );

    if (recurrence.laterEffectiveness === FIX_EFFECTIVENESS.EFFECTIVE) {

      relate(
        'SUPERSEDES',
        resolutionNodeId(recurrence.laterKey),
        resolutionNodeId(recurrence.earlierKey),
        'inferred-chronology',
        refs
      );

    }

  }


  // DOCUMENTED_IN — postmortems that mention a record.

  for (const postmortem of postmortems) {

    for (const key of postmortem.mentionedRecordKeys) {

      relate(
        'DOCUMENTED_IN',
        `issue:${key}`,
        postmortem.nodeId,
        'explicit-text-mention',
        [recordRef(key), documentRef(postmortem.id)]
      );

    }

  }


  // ADAPTED_FROM — the remediation strategy references historical fixes.

  if (strategy && strategy.mode !== 'generate') {

    const strategyId = `strategy:${change.key}`;

    addNode(strategyId, 'REMEDIATION_STRATEGY', `${strategy.mode} strategy for ${change.key}`, {
      mode: strategy.mode
    });

    for (const reference of strategy.references) {

      relate(
        'ADAPTED_FROM',
        strategyId,
        resolutionNodeId(reference.key),
        'strategy-candidate',
        [recordRef(reference.key)]
      );

    }

  }


  const countsByType = {};

  for (const relationship of relationships) {
    countsByType[relationship.type] = (countsByType[relationship.type] || 0) + 1;
  }


  return {
    nodes: Array.from(nodes.values()),
    relationships,
    statistics: {
      nodes: nodes.size,
      relationships: relationships.length,
      countsByType
    }
  };

}
