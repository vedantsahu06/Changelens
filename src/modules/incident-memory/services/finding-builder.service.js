/**
 * Evidence and finding construction for M2 — Incident Memory.
 *
 * Every finding references one or more evidence entries through
 * evidenceRefs, and every evidence entry points at a source record that
 * M0 collected (a Jira issue, an incident or a Confluence page). M2 never
 * produces a finding without supporting evidence.
 *
 * Severity rules (documented in docs/modules/M2-incident-memory.md):
 *
 *   Previous incident / prior failure
 *     unresolved and explicitly connected  -> high
 *     unresolved and inferred              -> medium
 *     resolved and explicitly linked       -> medium
 *     resolved otherwise                   -> low
 *     recorded fix was ineffective         -> raised by one level
 *     high-impact or SLA-breaching record  -> raised by one level
 *     (never above high)
 *
 *   Recurrence after fix (problem came back after a recorded fix)
 *     shares a mechanism with the change   -> high
 *     otherwise                            -> medium
 *
 *   Recurrence alert (pattern also present in the change)
 *     unresolved or ineffective prior fix,
 *     or a written root cause names it     -> high
 *     otherwise                            -> medium
 *
 *   Relevant postmortem
 *     mentions a relevant record or change -> medium
 *     shares a failure mechanism only      -> low
 *
 *   Strong similar historical issue        -> informational
 *     (low when its recorded fix was ineffective)
 *
 *   Downstream risk (the change blocks or causes the record)
 *     unresolved                           -> medium
 *     caused by the change and unresolved  -> high
 *     resolved                             -> low
 *     high-impact or SLA-breaching record  -> raised by one level
 *
 *   Open related bug or incident (created after the change)
 *     unresolved and explicitly connected  -> medium
 *     otherwise                            -> low
 *     high-impact or SLA-breaching record  -> raised by one level
 *
 *   Missing incident source                -> unknown
 *
 * Only HISTORICAL records (that existed before the change) are reported
 * as previous incidents or prior failures. Records created after the
 * change, or that the change blocks, are current work and are reported
 * as downstream risks or open related issues instead.
 */

import {
  LIMITS
} from '../config/incident-memory.config.js';

import {
  RECORD_RELATIONSHIP,
  RECORD_CLASS,
  RECORD_TIMING,
  LINK_ROLE
} from './record-extraction.service.js';

import {
  FIX_EFFECTIVENESS
} from './similarity.service.js';


const SEVERITY_ORDER = [
  'informational',
  'low',
  'medium',
  'high',
  'critical'
];


function raiseSeverity(severity) {

  const index = SEVERITY_ORDER.indexOf(severity);

  return index >= 0 && index < SEVERITY_ORDER.length - 2
    ? SEVERITY_ORDER[index + 1]
    : severity;

}


export function compareSeverity(a, b) {

  return SEVERITY_ORDER.indexOf(b) - SEVERITY_ORDER.indexOf(a);

}


export function recordEvidenceId(key) {

  return `M2:evidence:issue:${key}`;

}


export function documentEvidenceId(id) {

  return `M2:evidence:document:${id}`;

}


/**
 * Builds the evidence list for all reported matches and postmortems.
 */
export function buildEvidence(matches, postmortems) {

  const evidence = [];

  for (const { record } of matches) {

    evidence.push({

      id: recordEvidenceId(record.key),

      type: record.recordType,

      sources: record.origins,

      reference: record.key,

      nodeId: record.nodeId,

      title: record.summary,

      status: record.status,

      resolution: record.resolution,

      relationship: record.relationship,

      recordClass: record.recordClass || RECORD_CLASS.HISTORICAL,

      timing: record.timing || RECORD_TIMING.UNKNOWN,

      linkRelationship: record.linkRelationship || null,

      explicitlyLinked:
        record.relationship !== RECORD_RELATIONSHIP.INFERRED,

      retrievalEvidence: record.retrievalEvidence || null

    });

  }


  for (const postmortem of postmortems) {

    evidence.push({

      id: documentEvidenceId(postmortem.id),

      type: 'POSTMORTEM',

      sources: ['confluence'],

      reference: postmortem.id,

      nodeId: postmortem.nodeId,

      title: postmortem.title,

      webUrl: postmortem.webUrl,

      relationship: postmortem.relevance,

      explicitlyLinked:
        postmortem.relevance !== 'shared-failure-mechanism'

    });

  }


  return evidence;

}


function priorRecordSeverity(entry) {

  const { record, similarity } = entry;

  const unresolved =
    similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED;

  const connected =
    record.relationship !== RECORD_RELATIONSHIP.INFERRED;

  let severity;

  if (unresolved) {
    severity = connected ? 'high' : 'medium';
  } else if (record.relationship === RECORD_RELATIONSHIP.EXPLICIT_LINK) {
    severity = 'medium';
  } else {
    severity = 'low';
  }

  if (similarity.effectiveness === FIX_EFFECTIVENESS.INEFFECTIVE) {
    severity = raiseSeverity(severity);
  }

  if (record.highImpact || record.slaBreached === true) {
    severity = raiseSeverity(severity);
  }

  return severity;

}


function describeRelationship(record) {

  switch (record.relationship) {

    case RECORD_RELATIONSHIP.EXPLICIT_LINK:
      return 'explicitly linked to this change';

    case RECORD_RELATIONSHIP.TRAVERSED:
      return 'connected through the dependency chain';

    default:
      return 'inferred from historical similarity (not linked in Jira)';

  }

}


function describeOutcome(similarity, record) {

  switch (similarity.effectiveness) {

    case FIX_EFFECTIVENESS.UNRESOLVED:
      return `still unresolved (${record.status || 'status unknown'})`;

    case FIX_EFFECTIVENESS.EFFECTIVE:
      return `resolved as ${record.resolution}`;

    case FIX_EFFECTIVENESS.INEFFECTIVE:
      return `closed without an effective fix (${record.resolution})`;

    case FIX_EFFECTIVENESS.DUPLICATE:
      return 'closed as a duplicate';

    default:
      return 'resolution not recorded';

  }

}


/**
 * Prevention checks whose supporting records include the given key.
 */
function checksForRecord(preventionChecks, key) {

  return preventionChecks.filter(check =>
    check.sourceRecordKeys.includes(key)
  );

}


function describeCoverage(check) {

  switch (check.coverage.status) {

    case 'implemented':
      return ` Existing work appears to cover this: ${check.coverage.workItems.map(item => item.key).join(', ')} (done).`;

    case 'planned':
      return ` Planned in ${check.coverage.workItems.map(item => item.key).join(', ')}; confirm it covers this scenario.`;

    default:
      return ' No connected work covering this check was found.';

  }

}


/**
 * Findings for previous incidents and prior failures.
 */
function buildPriorRecordFindings(matches, preventionChecks) {

  const findings = [];

  for (const entry of matches) {

    const { record, similarity } = entry;

    if (
      record.recordType !== 'INCIDENT' &&
      record.recordType !== 'PRIOR_FAILURE'
    ) {
      continue;
    }

    // Records created after the change, or that the change blocks, are
    // not past failures; buildRelatedWorkFindings reports them.

    if (!isHistorical(record)) {
      continue;
    }

    // Inferred records only become findings when strongly similar.

    if (
      record.relationship === RECORD_RELATIONSHIP.INFERRED &&
      similarity.tier !== 'strong'
    ) {
      continue;
    }

    const isIncident = record.recordType === 'INCIDENT';

    const checks = checksForRecord(preventionChecks, record.key);

    const baseRecommendation =
      similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED
        ? `Confirm whether ${record.key} must be resolved before this change proceeds.`
        : `Review how ${record.key} was resolved and confirm the fix still holds for this change.`;

    findings.push({

      id: `M2:${isIncident ? 'previous-incident' : 'prior-failure'}:${record.key}`,

      category: isIncident ? 'previous-incident' : 'prior-failure',

      title: `${isIncident ? 'Previous incident' : 'Prior failure'} ${record.key}: ${record.summary || 'Untitled'}`,

      severity: priorRecordSeverity(entry),

      description:
        `${record.key} is ${describeRelationship(record)} and is ${describeOutcome(similarity, record)}.`,

      explanation: similarity.reasons,

      cautions: similarity.cautions,

      recommendation:
        checks.length > 0
          ? `${baseRecommendation} Prevention: ${checks.map(check => check.title).join('; ')}.`
          : baseRecommendation,

      lesson: record.lessons?.[0] || null,

      fixStatement: record.resolutionStatement || null,

      preventionCheckIds: checks.map(check => check.id),

      relationship: record.relationship,

      relevanceScore: similarity.score,

      evidenceRefs: [recordEvidenceId(record.key)],

      graphNodeIds: [record.nodeId]

    });

  }

  return findings;

}


/**
 * True when the record existed before the change (or its timing and
 * direction are unknown), so it can be presented as history.
 */
export function isHistorical(record) {

  return (record.recordClass || RECORD_CLASS.HISTORICAL) === RECORD_CLASS.HISTORICAL;

}


/**
 * Human wording for a record's age, e.g. "today" or "12 days ago".
 */
export function describeAge(ageDays) {

  if (ageDays === null || ageDays === undefined) return null;

  if (ageDays === 0) return 'today';

  if (ageDays === 1) return 'yesterday';

  return `${ageDays} days ago`;

}


function describeRecordKind(record) {

  const type = String(record.issueType || '').trim();

  if (record.recordType === 'INCIDENT') return 'incident';

  return type ? type.toLowerCase() : 'issue';

}


function relatedWorkSeverity(entry) {

  const { record, similarity } = entry;

  const unresolved =
    similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED;

  let severity;

  if (!unresolved) {
    severity = 'low';
  } else if (record.linkRole === LINK_ROLE.CAUSED_BY_CHANGE) {
    severity = 'high';
  } else if (
    record.recordClass === RECORD_CLASS.DOWNSTREAM ||
    record.relationship !== RECORD_RELATIONSHIP.INFERRED
  ) {
    severity = 'medium';
  } else {
    severity = 'low';
  }

  if (record.highImpact || record.slaBreached === true) {
    severity = raiseSeverity(severity);
  }

  return severity;

}


/**
 * Findings for connected records that are current rather than historical:
 *
 *   downstream-risk   – the change blocks (or causes) the record.
 *   open-related-bug  – the record was created after the change.
 *
 * Both keep the explicit-link signal, but they are never described as
 * past failures, because they cannot have happened before the change.
 */
function buildRelatedWorkFindings(matches, changeKey) {

  const findings = [];

  for (const entry of matches) {

    const { record, similarity } = entry;

    if (isHistorical(record)) continue;

    if (
      record.relationship === RECORD_RELATIONSHIP.INFERRED &&
      similarity.tier !== 'strong'
    ) {
      continue;
    }

    const kind = describeRecordKind(record);

    const age = describeAge(record.ageDays);

    const unresolved =
      similarity.effectiveness === FIX_EFFECTIVENESS.UNRESOLVED;

    const state = unresolved
      ? (record.status ? `still ${record.status}` : 'still open')
      : describeOutcome(similarity, record);

    const facts = [
      record.priority ? `${record.priority} priority` : null,
      state
    ].filter(Boolean).join(', ');

    const change = changeKey || 'This change';

    const downstream = record.recordClass === RECORD_CLASS.DOWNSTREAM;

    const caused = record.linkRole === LINK_ROLE.CAUSED_BY_CHANGE;

    let title;

    let description;

    let recommendation;

    if (caused) {

      title = `${unresolved ? 'Open ' : ''}${kind} caused by this change: ${record.key} ${record.summary || ''}`.trim();

      description =
        `${change} is recorded in Jira as causing ${record.key} (${facts}). ` +
        `This is a regression linked to the change itself, not a past failure.`;

      recommendation = unresolved
        ? `Resolve or explicitly accept ${record.key} before this change is released further.`
        : `Confirm the fix for ${record.key} is included in this change.`;

    } else if (downstream) {

      title = `Downstream ${kind} waiting on this change: ${record.key} ${record.summary || ''}`.trim();

      description =
        `${change} ${record.linkRelationship || 'blocks'} ${record.key} (${facts}).` +
        (age ? ` It was created ${age}, ` : ' ') +
        `so it is downstream work that depends on this change, not a past failure.`;

      recommendation = unresolved
        ? `Coordinate with the owner of ${record.key}: it cannot be completed until this change ships. Include it in the release plan.`
        : `${record.key} is already resolved; no action is needed for this change.`;

    } else {

      const inferred = record.relationship === RECORD_RELATIONSHIP.INFERRED;

      // Only an unresolved record is "open"; a resolved one is a recent
      // related record (often useful for its recorded fix).
      title = unresolved
        ? `Open related ${kind}: ${record.key} ${record.summary || ''}`.trim()
        : `${inferred ? 'Similar' : 'Related'} ${kind} raised after this change: ${record.key} ${record.summary || ''}`.trim();

      const link = record.relationship === RECORD_RELATIONSHIP.INFERRED
        ? 'is similar to this change (not linked in Jira)'
        : record.linkRelationship
          ? `is linked to this change ("${record.linkRelationship}")`
          : describeRelationship(record);

      description =
        `${record.key} ${link} and was created after the change` +
        (age ? ` (${age})` : '') +
        `, so it is ${unresolved ? 'current' : 'recent'} work rather than a past failure. It is ${facts}.` +
        (record.resolutionStatement ? ` Recorded fix: ${record.resolutionStatement}.` : '');

      recommendation = unresolved
        ? `Check whether ${record.key} is caused by or affects this change before release.`
        : `Check that this change keeps the fix for ${record.key} in place${record.lessons?.[0] ? ` (lesson: ${record.lessons[0].replace(/[.]+$/, '')})` : ''}.`;

    }

    findings.push({

      id: `M2:${downstream ? 'downstream-risk' : 'open-related-bug'}:${record.key}`,

      category: downstream ? 'downstream-risk' : 'open-related-bug',

      title,

      severity: relatedWorkSeverity(entry),

      description,

      explanation: similarity.reasons,

      cautions: similarity.cautions,

      recommendation,

      lesson: record.lessons?.[0] || null,

      fixStatement: record.resolutionStatement || null,

      rootCauseStatement: record.rootCauseStatement || null,

      preventionCheckIds: [],

      relationship: record.relationship,

      recordClass: record.recordClass,

      relevanceScore: similarity.score,

      evidenceRefs: [recordEvidenceId(record.key)],

      graphNodeIds: [record.nodeId]

    });

  }

  return findings;

}


/**
 * Findings for recurring root-cause patterns present in the change.
 */
function buildRecurrenceFindings(patterns, reportedKeys, preventionChecks) {

  const findings = [];

  for (const pattern of patterns) {

    if (!pattern.presentInChange) {
      continue;
    }

    const keys = pattern.recordKeys.filter(key => reportedKeys.has(key));

    if (keys.length === 0) {
      continue;
    }

    const check = preventionChecks.find(
      item => item.mechanism === pattern.id
    );

    findings.push({

      id: `M2:recurrence:${pattern.id}`,

      category: 'recurrence-alert',

      title: `Recurring failure pattern: ${pattern.label}`,

      severity:
        pattern.unresolvedRecords > 0 ||
        pattern.ineffectiveFixes > 0 ||
        pattern.rootCauseStatements.length > 0
          ? 'high'
          : 'medium',

      documentedRootCauses: pattern.rootCauseStatements.length,

      description:
        `This change involves ${pattern.label.toLowerCase()}, which appears in ${pattern.occurrences} relevant historical records (${keys.slice(0, 5).join(', ')}).`,

      explanation: pattern.rootCauseStatements.map(
        item => `${item.key}: ${item.statement}`
      ),

      cautions: [
        'Failure mechanisms are detected from recorded wording and should be confirmed by an engineer.'
      ],

      recommendation: check
        ? `${check.title}: ${check.check}${describeCoverage(check)}`
        : `Add verification that this change handles ${pattern.label.toLowerCase()} safely, and review the referenced records before release.`,

      preventionCheckIds: check ? [check.id] : [],

      relationship: 'INFERRED',

      evidenceRefs: keys.map(recordEvidenceId),

      graphNodeIds: keys.map(key => `issue:${key}`)

    });

  }

  return findings;

}


/**
 * Findings for relevant postmortems.
 */
function buildPostmortemFindings(postmortems) {

  return postmortems.map(postmortem => ({

    id: `M2:postmortem:${postmortem.id}`,

    category: 'relevant-postmortem',

    title: `Relevant postmortem: ${postmortem.title}`,

    severity:
      postmortem.relevance === 'shared-failure-mechanism'
        ? 'low'
        : 'medium',

    description:
      (
        postmortem.mentionedRecordKeys.length > 0
          ? `Documents ${postmortem.mentionedRecordKeys.join(', ')}.`
          : postmortem.mentionsChange
            ? 'Mentions this change.'
            : `Shares failure mechanisms with this change: ${postmortem.sharedMechanisms.join(', ')}.`
      ) +
      (postmortem.lessons.length > 0
        ? ` Lesson: ${postmortem.lessons[0]}`
        : ''),

    lesson: postmortem.lessons[0] || null,

    explanation: postmortem.lessons,

    cautions: [],

    recommendation:
      postmortem.lessons.length > 0
        ? 'Review the documented lessons and confirm they are addressed by this change.'
        : 'Review this postmortem before release; no explicit lessons were detected automatically.',

    relationship:
      postmortem.relevance === 'shared-failure-mechanism'
        ? 'INFERRED'
        : 'DOCUMENT_MENTION',

    evidenceRefs: [documentEvidenceId(postmortem.id)],

    graphNodeIds: [postmortem.nodeId]

  }));

}


/**
 * Findings for strongly similar historical issues (inferred only).
 */
function buildSimilarIssueFindings(matches) {

  return matches
    .filter(({ record, similarity }) =>
      record.recordType === 'HISTORICAL_ISSUE' &&
      isHistorical(record) &&
      similarity.tier === 'strong'
    )
    .slice(0, LIMITS.maxSimilarIssueFindings)
    .map(({ record, similarity }) => ({

      id: `M2:similar-issue:${record.key}`,

      category: 'similar-historical-issue',

      title: `Similar historical issue ${record.key}: ${record.summary || 'Untitled'}`,

      severity:
        similarity.effectiveness === FIX_EFFECTIVENESS.INEFFECTIVE
          ? 'low'
          : 'informational',

      description:
        `${record.key} was ${describeOutcome(similarity, record)}. Relevance score ${similarity.score}.`,

      explanation: similarity.reasons,

      cautions: similarity.cautions,

      recommendation:
        similarity.effectiveness === FIX_EFFECTIVENESS.EFFECTIVE
          ? `Use the resolution of ${record.key} as a reference.`
          : `Review ${record.key} for lessons; its recorded fix may not be reusable.`,

      relationship: record.relationship,

      relevanceScore: similarity.score,

      evidenceRefs: [recordEvidenceId(record.key)],

      graphNodeIds: [record.nodeId]

    }));

}


/**
 * Finding raised when the operational incident source is unavailable.
 */
function buildCoverageFindings(coverage) {

  const incidents = coverage.sources.jiraServiceManagement;

  if (incidents?.status === 'collected' && incidents.dataPresent) {
    return [];
  }

  return [{

    id: 'M2:coverage:operational-incidents',

    category: 'coverage-gap',

    title: 'Previous incidents could not be fully evaluated',

    severity: 'unknown',

    description:
      `Operational incident data is ${incidents?.status || 'unavailable'}. The absence of incidents is not evidence of safety.`,

    explanation: [],

    cautions: [],

    recommendation:
      'Check incident history manually or retry once the incident source is available.',

    relationship: 'NONE',

    evidenceRefs: [],

    graphNodeIds: []

  }];

}


/**
 * Findings for problems that came back after a recorded fix.
 */
function buildRecurredAfterFixFindings(recurrences, change) {

  const changeMechanisms = new Set(change.mechanisms);

  return recurrences.map(recurrence => {

    const sharedWithChange = recurrence.sharedMechanisms.some(
      mechanism => changeMechanisms.has(mechanism)
    );

    return {

      id: `M2:recurred-after-fix:${recurrence.laterKey}:${recurrence.earlierKey}`,

      category: 'recurrence-after-fix',

      title: `${recurrence.laterKey} recurred after the fix for ${recurrence.earlierKey}`,

      severity: sharedWithChange ? 'high' : 'medium',

      description:
        `${recurrence.earlierKey} was resolved, but ${recurrence.laterKey} was raised later with the same failure mechanism (${recurrence.sharedMechanisms.join(', ')}) on connected components or services.`,

      explanation: [
        `${recurrence.earlierKey} resolved ${recurrence.earlierResolvedAt}`,
        `${recurrence.laterKey} created ${recurrence.laterCreatedAt}`
      ],

      cautions: [
        'Recurrence is inferred from dates, shared mechanisms and shared components or services.'
      ],

      recommendation:
        `Do not rely on the fix for ${recurrence.earlierKey} alone; review why the problem returned in ${recurrence.laterKey}.`,

      relationship: 'INFERRED',

      evidenceRefs: [
        recordEvidenceId(recurrence.laterKey),
        recordEvidenceId(recurrence.earlierKey)
      ],

      graphNodeIds: [
        `issue:${recurrence.laterKey}`,
        `issue:${recurrence.earlierKey}`
      ]

    };

  });

}


/**
 * Builds the complete, de-duplicated and ordered finding list.
 */
export function buildFindings({
  change,
  matches,
  patterns,
  postmortems,
  coverage,
  recurrences = [],
  preventionChecks = []
}) {

  const reportedKeys = new Set(matches.map(({ record }) => record.key));

  const all = [
    ...buildRecurrenceFindings(patterns, reportedKeys, preventionChecks),
    ...buildRecurredAfterFixFindings(recurrences, change),
    ...buildPriorRecordFindings(matches, preventionChecks),
    ...buildRelatedWorkFindings(matches, change?.key),
    ...buildPostmortemFindings(postmortems),
    ...buildSimilarIssueFindings(matches),
    ...buildCoverageFindings(coverage)
  ];

  const unique = new Map();

  for (const finding of all) {

    if (!unique.has(finding.id)) {
      unique.set(finding.id, finding);
    }

  }

  return Array.from(unique.values()).sort((a, b) =>
    compareSeverity(a.severity, b.severity)
  );

}
