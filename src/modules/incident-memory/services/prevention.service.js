/**
 * Prevention check proposals for M2 — Incident Memory.
 *
 * The specification asks Incident Memory to produce "historical lessons
 * and proposed prevention checks" (for example an idempotency regression
 * check for a payment retry change). Two kinds of prevention actions are
 * produced:
 *
 *   1. Catalogue checks – when a failure mechanism present in the change
 *      also appears in relevant history, the matching concrete check from
 *      PREVENTION_CATALOGUE is proposed (what to verify and what passing
 *      evidence looks like).
 *
 *   2. Documented actions – lessons and action items written in relevant
 *      postmortems or historical records, quoted verbatim.
 *
 * For every catalogue check, M2 also looks at the connected work of the
 * change to see whether a matching test or safeguard is already planned
 * or done. A check without such work is reported as "no-evidence-found",
 * which does not mean the check is missing — only that M0 did not
 * collect evidence of it.
 */

import {
  PREVENTION_CATALOGUE,
  LIMITS
} from '../config/incident-memory.config.js';

import {
  detectMechanisms,
  getMechanismLabel
} from './text-analysis.service.js';

import {
  RECORD_RELATIONSHIP
} from './record-extraction.service.js';

import {
  FIX_EFFECTIVENESS
} from './similarity.service.js';


const MAX_DOCUMENTED_ACTIONS = 10;


/**
 * Small deterministic hash used to build stable identifiers for quoted
 * lessons (djb2).
 */
function stableHash(text) {

  let hash = 5381;

  for (let index = 0; index < text.length; index++) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }

  return hash.toString(36);

}


function evidenceRef(key) {

  return `M2:evidence:issue:${key}`;

}


/**
 * Finds connected work that already covers a mechanism.
 */
function assessCoverage(change, mechanism) {

  const workItems = (change.verificationWork || []).filter(item =>
    item.mechanisms.includes(mechanism)
  );

  if (workItems.length === 0) {

    return {
      status: 'no-evidence-found',
      workItems: []
    };

  }

  const done = workItems.some(item => item.statusCategory === 'done');

  return {
    status: done ? 'implemented' : 'planned',
    workItems: workItems.map(item => ({
      key: item.key,
      summary: item.summary,
      status: item.status
    }))
  };

}


/**
 * Proposes catalogue checks for mechanisms that the change shares with
 * relevant history.
 */
function buildCatalogueChecks(change, matches, patterns, postmortems) {

  const checks = [];

  const patternById = new Map(patterns.map(pattern => [pattern.id, pattern]));


  const changeMechanisms = new Set(change.mechanisms);


  // Mechanisms named in the written root cause or fix of a relevant past
  // failure. A change to retries rarely says "idempotency", but when a
  // linked or strongly similar failure says "Root cause: retry was not
  // idempotent", the idempotency check is the one that matters most. Only
  // records linked to the change in Jira, or strong matches that share a
  // mechanism with it, contribute.

  const rootCauseMechanisms = new Set();

  for (const { record, similarity } of matches) {

    const linked = record.relationship !== RECORD_RELATIONSHIP.INFERRED;

    const strongShared =
      similarity.tier === 'strong' &&
      record.mechanisms.some(mechanism => changeMechanisms.has(mechanism));

    if (!linked && !strongShared) continue;

    for (const statement of [record.rootCauseStatement, record.resolutionStatement]) {
      for (const mechanism of statement ? detectMechanisms(statement) : []) {
        rootCauseMechanisms.add(mechanism);
      }
    }

  }


  const candidates = [
    ...change.mechanisms,
    ...[...rootCauseMechanisms].filter(mechanism => !changeMechanisms.has(mechanism))
  ];


  for (const mechanism of candidates) {

    const catalogue = PREVENTION_CATALOGUE[mechanism];

    if (!catalogue) continue;


    // Records that support this check: connected records, or inferred
    // records with a strong match, that exhibit the same mechanism.

    const supporting = matches.filter(({ record, similarity }) =>
      (
        record.mechanisms.includes(mechanism) ||
        [record.rootCauseStatement, record.resolutionStatement].some(statement =>
          statement && detectMechanisms(statement).includes(mechanism)
        )
      ) &&
      (
        record.relationship !== RECORD_RELATIONSHIP.INFERRED ||
        similarity.tier === 'strong'
      )
    );

    const pattern = patternById.get(mechanism);

    if (supporting.length === 0 && !pattern?.presentInChange) {
      continue;
    }

    const keys = [
      ...new Set([
        ...supporting.map(({ record }) => record.key),
        ...(pattern?.recordKeys || [])
      ])
    ].filter(key =>
      matches.some(({ record }) => record.key === key)
    );

    if (keys.length === 0) continue;


    // Written root causes (in records or postmortems) that name the
    // mechanism are the strongest evidence that the check matters.

    const rootCauseSupport =
      matches.filter(({ record }) =>
        keys.includes(record.key) &&
        [record.rootCauseStatement, record.resolutionStatement].some(statement =>
          statement && detectMechanisms(statement).includes(mechanism)
        )
      ).length +
      postmortems.filter(postmortem =>
        postmortem.rootCauseStatement &&
        detectMechanisms(postmortem.rootCauseStatement).includes(mechanism)
      ).length;

    const unresolvedOrIneffective = matches.some(({ record, similarity }) =>
      keys.includes(record.key) &&
      (
        similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED ||
        similarity.effectiveness === FIX_EFFECTIVENESS.INEFFECTIVE
      )
    );


    // Named in a past root cause or fix but not mentioned by the change
    // itself: the hidden risk that history warns about.

    const hiddenRisk =
      !changeMechanisms.has(mechanism) && rootCauseSupport > 0;


    checks.push({

      id: `M2:prevention:${mechanism}`,

      kind: 'catalogue-check',

      mechanism,

      mechanismLabel: getMechanismLabel(mechanism),

      title: catalogue.title,

      check: catalogue.check,

      expectedEvidence: catalogue.evidence,

      priority: hiddenRisk
        ? 'high'
        : pattern?.presentInChange
          ? unresolvedOrIneffective || rootCauseSupport > 0 ? 'high' : 'medium'
          : rootCauseSupport > 0 ? 'medium' : 'low',

      rootCauseSupport,

      hiddenRisk,

      basis: hiddenRisk
        ? 'historical-root-cause'
        : pattern?.presentInChange
          ? 'recurring-pattern'
          : 'related-record',

      sourceRecordKeys: keys,

      evidenceRefs: keys.map(evidenceRef),

      coverage: assessCoverage(change, mechanism)

    });

  }


  const order = { high: 0, medium: 1, low: 2 };

  return checks.sort((a, b) =>
    order[a.priority] - order[b.priority] ||
    b.rootCauseSupport - a.rootCauseSupport ||
    Number(b.hiddenRisk) - Number(a.hiddenRisk) ||
    b.sourceRecordKeys.length - a.sourceRecordKeys.length ||
    a.mechanism.localeCompare(b.mechanism)
  );

}


/**
 * Collects lessons and action items quoted from relevant postmortems and
 * from the descriptions of relevant historical records.
 */
function buildDocumentedActions(change, matches, postmortems) {

  const actions = [];

  const seen = new Set();

  const changeMechanisms = new Set(change.mechanisms);


  function add(text, source) {

    const normalized = text.trim().toLowerCase();

    if (!normalized || seen.has(normalized)) return;

    seen.add(normalized);

    const mechanisms = detectMechanisms(text);

    actions.push({

      id: `M2:prevention:lesson:${stableHash(normalized)}`,

      kind: 'documented-lesson',

      text,

      mechanisms,

      appliesToChange: mechanisms.some(mechanism =>
        changeMechanisms.has(mechanism)
      ),

      ...source

    });

  }


  for (const postmortem of postmortems) {

    for (const lesson of postmortem.lessons) {

      add(lesson, {
        sourceType: 'POSTMORTEM',
        sourceId: postmortem.id,
        sourceTitle: postmortem.title,
        evidenceRefs: [`M2:evidence:document:${postmortem.id}`]
      });

    }

  }


  for (const { record } of matches) {

    for (const lesson of record.lessons || []) {

      add(lesson, {
        sourceType: record.recordType,
        sourceId: record.key,
        sourceTitle: record.summary,
        evidenceRefs: [evidenceRef(record.key)]
      });

    }

  }


  // Lessons that apply to a mechanism in the change come first.

  return actions
    .sort((a, b) =>
      Number(b.appliesToChange) - Number(a.appliesToChange)
    )
    .slice(0, MAX_DOCUMENTED_ACTIONS);

}


/**
 * Builds every prevention action for the change.
 */
export function buildPreventionActions({
  change,
  matches,
  patterns,
  postmortems
}) {

  return {

    checks: buildCatalogueChecks(change, matches, patterns, postmortems),

    documentedActions: buildDocumentedActions(change, matches, postmortems),

    note:
      `Catalogue checks are proposed from failure mechanisms shared with history. Documented actions are quoted from sources (at most ${LIMITS.maxLessonsPerDocument} per document).`

  };

}
