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
 *   Missing incident source                -> unknown
 */

import {
  LIMITS
} from '../config/incident-memory.config.js';

import {
  RECORD_RELATIONSHIP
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
