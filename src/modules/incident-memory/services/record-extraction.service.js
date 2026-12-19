/**
 * Record extraction for M2 — Incident Memory.
 *
 * M2 never calls Atlassian APIs itself. It reads the validated M0
 * context snapshot and converts the relevant parts into two shapes:
 *
 *   1. A "change profile" describing the engineering change under review.
 *   2. A list of "historical records": prior incidents, prior failures in
 *      the connected dependency context, and independently retrieved
 *      historical issues.
 *
 * The relationship of every record to the change is preserved so that an
 * explicit Jira link is never confused with an inferred similarity.
 */

import {
  FAILURE_ISSUE_TYPES,
  HIGH_IMPACT_LEVELS,
  VERIFICATION_MARKERS,
  RECENT_DAYS,
  LIMITS
} from '../config/incident-memory.config.js';

import {
  tokenize,
  termList,
  termFrequencies,
  detectMechanisms,
  detectTechnologies,
  extractRootCauseStatement,
  extractResolutionStatement,
  extractLessons,
  toText
} from './text-analysis.service.js';


const DAY_MS = 24 * 60 * 60 * 1000;


/**
 * Parses an ISO timestamp, returning null for missing or invalid values.
 */
export function parseTime(value) {

  if (!value) return null;

  const time = Date.parse(value);

  return Number.isFinite(time) ? time : null;

}


/**
 * How a historical record is connected to the change, strongest first.
 */
export const RECORD_RELATIONSHIP = Object.freeze({

  // The record is directly linked to the change in Jira.
  EXPLICIT_LINK: 'EXPLICIT_LINK',

  // The record was reached through multi-hop dependency traversal.
  TRAVERSED: 'TRAVERSED',

  // The record was found by search / similarity only (no Jira link).
  INFERRED: 'INFERRED'

});


/**
 * Where a record sits relative to the change in time.
 *
 * A record created after the change was opened cannot be a *past*
 * failure of that change: it is current or downstream work.
 */
export const RECORD_TIMING = Object.freeze({
  BEFORE_CHANGE: 'before-change',
  AFTER_CHANGE: 'after-change',
  UNKNOWN: 'unknown'
});


/**
 * What the direct Jira link between the change and a record means, read
 * from the change's side of the link.
 *
 *   DOWNSTREAM        – the change blocks the record ("PLAT-30 blocks X"),
 *                       so the record waits on the change.
 *   CAUSED_BY_CHANGE  – the change is recorded as causing the record.
 *   UPSTREAM          – the record blocks the change or is a prerequisite.
 *   RELATED           – any other link ("relates to", "duplicates", ...).
 *   null              – no direct link (traversed or inferred records).
 */
export const LINK_ROLE = Object.freeze({
  DOWNSTREAM: 'DOWNSTREAM',
  CAUSED_BY_CHANGE: 'CAUSED_BY_CHANGE',
  UPSTREAM: 'UPSTREAM',
  RELATED: 'RELATED'
});


/**
 * How M2 treats a record once time and link direction are known.
 *
 *   HISTORICAL    – existed before the change: a genuine past record.
 *   DOWNSTREAM    – work the change blocks or causes: a downstream risk.
 *   OPEN_RELATED  – created after the change and not downstream: current
 *                   related work (for example an open related bug).
 */
export const RECORD_CLASS = Object.freeze({
  HISTORICAL: 'HISTORICAL',
  DOWNSTREAM: 'DOWNSTREAM',
  OPEN_RELATED: 'OPEN_RELATED'
});


/**
 * Classifies a Jira link name, as seen from the change, into a LINK_ROLE.
 * Jira link names are configurable, so matching uses common wording.
 */
export function classifyLinkRole(relationship) {

  const text = String(relationship || '').trim().toLowerCase();

  if (!text) return null;

  if (/^(is )?caused by\b|^is (a )?result of\b/.test(text)) {
    return LINK_ROLE.RELATED;
  }

  if (/^causes\b|^introduced\b|^created\b/.test(text)) {
    return LINK_ROLE.CAUSED_BY_CHANGE;
  }

  if (/^blocks\b|^is depended on by\b|^is required by\b|^is prerequisite (for|of)\b/.test(text)) {
    return LINK_ROLE.DOWNSTREAM;
  }

  if (/^is blocked by\b|^depends on\b|^requires\b|^has prerequisite\b/.test(text)) {
    return LINK_ROLE.UPSTREAM;
  }

  return LINK_ROLE.RELATED;

}


/**
 * Decides the record class from timing and link role.
 */
export function classifyRecord({ timing, linkRole }) {

  if (
    linkRole === LINK_ROLE.DOWNSTREAM ||
    linkRole === LINK_ROLE.CAUSED_BY_CHANGE
  ) {
    return RECORD_CLASS.DOWNSTREAM;
  }

  if (timing === RECORD_TIMING.AFTER_CHANGE) {
    return RECORD_CLASS.OPEN_RELATED;
  }

  return RECORD_CLASS.HISTORICAL;

}


const RELATIONSHIP_STRENGTH = {
  [RECORD_RELATIONSHIP.EXPLICIT_LINK]: 3,
  [RECORD_RELATIONSHIP.TRAVERSED]: 2,
  [RECORD_RELATIONSHIP.INFERRED]: 1
};


/**
 * Normalises a JSM severity value which may be a string or an option
 * object depending on the custom field configuration.
 */
function normalizeSeverity(value) {

  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }

  if (typeof value === 'object') {
    return value.value || value.name || null;
  }

  return null;

}


function lowerList(values) {

  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map(value => String(value ?? '').trim().toLowerCase())
        .filter(Boolean)
    )
  ];

}


function componentNames(components) {

  return lowerList(
    (Array.isArray(components) ? components : [])
      .map(component =>
        typeof component === 'string'
          ? component
          : component?.name
      )
  );

}


/**
 * Builds the profile of the engineering change under review.
 */
export function buildChangeProfile(snapshot) {

  const context = snapshot?.context || {};

  const jira = context.jira || {};

  const issue = jira.issue || {};

  const traversal = context.dependencyTraversal;

  const operational = context.jiraServiceManagement;


  const labels = lowerList(jira.labels);

  const components = componentNames(jira.components);

  // Optional M0 Bitbucket code intelligence. When absent (older snapshots
  // or no authorized Bitbucket connection) the change profile stays
  // exactly as before.
  const rawCodeContext = context.codeContext?.provider === 'bitbucket'
    ? context.codeContext
    : null;

  const codeChangedFiles = (rawCodeContext?.changedFiles || [])
    .map(file => file?.path || file?.newPath || file?.oldPath)
    .filter(Boolean);

  const codeChangedSymbols = (rawCodeContext?.changedSymbols || [])
    .map(symbol => symbol?.name)
    .filter(Boolean);

  const codeFindings = (rawCodeContext?.findings || []).map(finding => ({
    id: finding.id || null,
    ruleId: finding.ruleId || finding.category || null,
    title: finding.title || null,
    severity: finding.severity || null,
    filePath: finding.filePath || null
  }));

  const codeDependencies = (rawCodeContext?.dependencies || [])
    .map(dep => dep?.packageName || dep?.targetPath || dep?.target)
    .filter(Boolean);

  const codeHistoricalIssueKeys = new Set(
    (rawCodeContext?.historicalChanges || [])
      .map(change => change?.issueKey)
      .filter(Boolean)
  );

  const codeText = rawCodeContext
    ? [
        ...codeChangedFiles,
        ...codeChangedSymbols,
        ...codeFindings.map(finding => finding.title),
        ...codeDependencies
      ].map(value => toText(value)).join('\n')
    : '';

  const text = [
    issue.summary,
    issue.description,
    labels.join(' '),
    components.join(' '),
    codeText
  ]
    .map(value => toText(value))
    .join('\n');


  // Keys of issues explicitly linked to the change.

  const directlyLinkedKeys = new Set(
    (jira.relationships?.linkedIssues || [])
      .map(link => link?.target?.key)
      .filter(Boolean)
  );


  // How each directly linked issue relates to the change, read from the
  // change's side of the link. When an issue has several links to the
  // change, a downstream or causal link wins over a plain relation,
  // because it says the most about risk.

  const ROLE_PRIORITY = {
    [LINK_ROLE.CAUSED_BY_CHANGE]: 4,
    [LINK_ROLE.DOWNSTREAM]: 3,
    [LINK_ROLE.UPSTREAM]: 2,
    [LINK_ROLE.RELATED]: 1
  };

  const directLinks = new Map();

  for (const link of jira.relationships?.linkedIssues || []) {

    const key = link?.target?.key;

    if (!key) continue;

    const role = classifyLinkRole(link.relationship);

    const existing = directLinks.get(key);

    if (
      !existing ||
      (ROLE_PRIORITY[role] || 0) > (ROLE_PRIORITY[existing.role] || 0)
    ) {
      directLinks.set(key, {
        relationship: link.relationship || null,
        direction: link.direction || null,
        role
      });
    }

  }


  // Keys of every issue present in the explicit dependency context.

  const connectedKeys = new Set([
    issue.key,
    ...directlyLinkedKeys,
    ...(traversal?.issues || []).map(item => item?.key)
  ].filter(Boolean));


  // Services associated with the change through explicitly connected
  // incidents. Services attached only to inferred incidents are not
  // treated as associated with the change.

  const serviceIds = new Set();

  for (const incident of operational?.incidents || []) {

    const relationship = incident?.discovery?.relationship;

    if (
      relationship === 'EXPLICIT_INCIDENT_LINK' ||
      relationship === 'TRAVERSED_INCIDENT'
    ) {

      for (const serviceId of incident.affectedServiceIds || []) {
        serviceIds.add(serviceId);
      }

    }

  }


  // Connected work items that already verify or safeguard a failure
  // mechanism (for example "Add payment retry regression tests"). They
  // show whether a proposed prevention check is already planned.

  const verificationWork = [];

  for (const item of traversal?.issues || []) {

    if (!item?.key || item.key === issue.key) continue;

    const issueType = String(item.issueType || '').toLowerCase();

    if (FAILURE_ISSUE_TYPES.has(issueType)) continue;

    const itemText = `${toText(item.summary)}\n${toText(item.description, 4000)}`;

    if (!VERIFICATION_MARKERS.test(itemText) && issueType !== 'test') {
      continue;
    }

    const mechanisms = detectMechanisms(itemText);

    if (mechanisms.length === 0) continue;

    verificationWork.push({
      key: item.key,
      nodeId: `issue:${item.key}`,
      summary: item.summary || '',
      status: item.status || null,
      statusCategory: item.statusCategory || null,
      mechanisms
    });

  }


  return {

    key: issue.key || null,

    nodeId: issue.key ? `issue:${issue.key}` : null,

    summary: issue.summary || '',

    terms: termFrequencies(termList(text)),

    summaryTerms: termFrequencies(termList(issue.summary)),

    verificationWork,

    issueType: issue.issueType || null,

    labels,

    components,

    directlyLinkedKeys,

    directLinks,

    createdAt: parseTime(issue.createdAt),

    connectedKeys,

    serviceIds,

    tokens: tokenize(text),

    mechanisms: detectMechanisms(text),

    technologies: detectTechnologies(text),

    codeHistoricalIssueKeys,

    codeFootprint: rawCodeContext
      ? {
          provider: 'bitbucket',
          status: rawCodeContext.status || 'collected',
          changedFiles: codeChangedFiles,
          changedSymbols: [...new Set(codeChangedSymbols)],
          findings: codeFindings,
          historicalIssueKeys: [...codeHistoricalIssueKeys],
          coverage: rawCodeContext.coverage || {},
          repositoryIds: (rawCodeContext.repositories || []).map(repo => repo.id).filter(Boolean)
        }
      : null

  };

}


/**
 * Indexes pull requests by the issue keys they are linked to.
 */
function indexPullRequests(snapshot) {

  const index = new Map();

  const pullRequests =
    snapshot?.context?.developmentContext?.pullRequests || [];

  for (const pr of pullRequests) {

    for (const key of pr?.linkedIssues || []) {

      const existing = index.get(key) || [];

      if (existing.length >= 5) {
        continue;
      }

      existing.push({
        id: pr.id,
        nodeId: pr.id ? `external:${pr.id}` : null,
        title: pr.title || pr.name || null,
        status: pr.status || pr.state || null,
        url: pr.url || pr.webUrl || null
      });

      index.set(key, existing);

    }

  }

  return index;

}


/**
 * Creates a normalised historical record.
 */
function createRecord({
  item,
  recordType,
  origin,
  relationship,
  pullRequestIndex,
  changeProfile,
  extra = {}
}) {

  const labels = lowerList(item.labels);

  const components = componentNames(item.components);

  const description = toText(item.description);

  const text = [
    item.summary,
    description,
    labels.join(' '),
    components.join(' ')
  ]
    .map(value => toText(value))
    .join('\n');


  const createdAt = parseTime(item.createdAt);

  const ageDays =
    createdAt === null
      ? null
      : Math.max(0, Math.floor((Date.now() - createdAt) / DAY_MS));

  const severity = normalizeSeverity(item.severity);


  // Timing relative to the change. Records created after the change was
  // opened are current or downstream work, never past failures.

  const changeCreatedAt = changeProfile?.createdAt ?? null;

  const timing =
    createdAt === null || changeCreatedAt === null
      ? RECORD_TIMING.UNKNOWN
      : createdAt > changeCreatedAt
        ? RECORD_TIMING.AFTER_CHANGE
        : RECORD_TIMING.BEFORE_CHANGE;

  const directLink = changeProfile?.directLinks?.get(item.key) || null;

  const linkRole = directLink?.role || null;


  return {

    key: item.key,

    id: item.id || null,

    terms: termFrequencies(termList(text)),

    summaryTerms: termFrequencies(termList(item.summary)),

    resolutionStatement: extractResolutionStatement(description),

    lessons: extractLessons(description, 2),

    ageDays,

    recent: ageDays !== null && ageDays <= RECENT_DAYS,

    highImpact:
      HIGH_IMPACT_LEVELS.has(String(item.priority || '').toLowerCase()) ||
      HIGH_IMPACT_LEVELS.has(String(severity || '').toLowerCase()),

    nodeId: `issue:${item.key}`,

    recordType,

    origins: [origin],

    relationship,

    timing,

    linkRole,

    linkRelationship: directLink?.relationship || null,

    recordClass: classifyRecord({ timing, linkRole }),

    summary: item.summary || '',

    issueType: item.issueType || null,

    status: item.status || null,

    statusCategory: item.statusCategory || null,

    resolution: item.resolution || null,

    resolvedAt: item.resolvedAt || null,

    createdAt: item.createdAt || null,

    priority: item.priority || null,

    severity,

    projectKey: item.projectKey || item.project?.key || null,

    labels,

    components,

    serviceIds: [
      ...new Set(item.affectedServiceIds || [])
    ],

    linkedIssueKeys: [
      ...new Set([
        ...(item.linkedIssues || [])
          .map(value =>
            typeof value === 'string'
              ? value
              : value?.target?.key
          )
          .filter(Boolean),
        ...(item.linkedIssueKeys || [])
      ])
    ],

    pullRequests: pullRequestIndex.get(item.key) || [],

    rootCauseStatement: extractRootCauseStatement(description),

    tokens: tokenize(text),

    mechanisms: detectMechanisms(text),

    technologies: detectTechnologies(text),

    ...extra

  };

}


/**
 * Merges two records describing the same Jira issue.
 *
 * The strongest relationship wins, origins are combined, and incident
 * data from JSM takes precedence over plain Jira data.
 */
function mergeRecords(existing, incoming) {

  const preferIncoming =
    incoming.recordType === 'INCIDENT' &&
    existing.recordType !== 'INCIDENT';

  const base = preferIncoming ? incoming : existing;

  const other = preferIncoming ? existing : incoming;

  const strongest =
    RELATIONSHIP_STRENGTH[incoming.relationship] >
    RELATIONSHIP_STRENGTH[existing.relationship]
      ? incoming.relationship
      : existing.relationship;

  return {

    ...other,

    ...base,

    relationship: strongest,

    origins: [
      ...new Set([...existing.origins, ...incoming.origins])
    ],

    serviceIds: [
      ...new Set([...existing.serviceIds, ...incoming.serviceIds])
    ],

    linkedIssueKeys: [
      ...new Set([
        ...existing.linkedIssueKeys,
        ...incoming.linkedIssueKeys
      ])
    ],

    retrievalEvidence:
      base.retrievalEvidence || other.retrievalEvidence || null

  };

}


/**
 * Extracts every historical record relevant to M2 from the snapshot.
 *
 * Returns the records together with simple extraction statistics. The
 * number of records is bounded by LIMITS.maxRecords.
 */
export function extractHistoricalRecords(snapshot, changeProfile) {

  const context = snapshot?.context || {};

  const pullRequestIndex = indexPullRequests(snapshot);

  const records = new Map();

  let truncated = false;


  function addRecord(record) {

    if (!record.key || record.key === changeProfile.key) {
      return;
    }

    const existing = records.get(record.key);

    if (existing) {
      records.set(record.key, mergeRecords(existing, record));
      return;
    }

    if (records.size >= LIMITS.maxRecords) {
      truncated = true;
      return;
    }

    records.set(record.key, record);

  }


  // 1. Operational incidents from Jira Service Management.

  const incidentRelationship = {
    EXPLICIT_INCIDENT_LINK: RECORD_RELATIONSHIP.EXPLICIT_LINK,
    TRAVERSED_INCIDENT: RECORD_RELATIONSHIP.TRAVERSED,
    POTENTIALLY_RELATED_INCIDENT: RECORD_RELATIONSHIP.INFERRED
  };

  for (const incident of context.jiraServiceManagement?.incidents || []) {

    if (!incident?.key) continue;

    addRecord(createRecord({
      item: incident,
      recordType: 'INCIDENT',
      origin: 'jiraServiceManagement',
      relationship:
        incidentRelationship[incident.discovery?.relationship] ||
        RECORD_RELATIONSHIP.INFERRED,
      pullRequestIndex,
      changeProfile,
      extra: {
        // SLA breach information from native JSM enrichment, when
        // available. null means unknown, not "no breach".
        slaBreached:
          typeof incident.nativeJsm?.sla?.statistics?.breachedMetrics ===
            'number'
            ? incident.nativeJsm.sla.statistics.breachedMetrics > 0
            : null
      }
    }));

  }


  // 2. Prior failures (bugs, incidents, problems) in the explicitly
  //    connected dependency context.

  for (const issue of context.dependencyTraversal?.issues || []) {

    if (!issue?.key || issue.key === changeProfile.key) continue;

    const issueType = String(issue.issueType || '').toLowerCase();

    if (!FAILURE_ISSUE_TYPES.has(issueType)) continue;

    addRecord(createRecord({
      item: issue,
      recordType: 'PRIOR_FAILURE',
      origin: 'dependencyTraversal',
      relationship:
        issue.depth === 1 ||
        changeProfile.directlyLinkedKeys.has(issue.key)
          ? RECORD_RELATIONSHIP.EXPLICIT_LINK
          : RECORD_RELATIONSHIP.TRAVERSED,
      pullRequestIndex,
      changeProfile,
      extra: {
        depth: issue.depth ?? null
      }
    }));

  }


  // 3. Independently retrieved historical issues (no Jira link).

  for (const candidate of context.historicalKnowledge?.candidates || []) {

    if (!candidate?.key) continue;

    addRecord(createRecord({
      item: candidate,
      recordType: 'HISTORICAL_ISSUE',
      origin: 'historicalKnowledge',
      relationship: RECORD_RELATIONSHIP.INFERRED,
      pullRequestIndex,
      changeProfile,
      extra: {
        retrievalEvidence: candidate.retrievalEvidence || null
      }
    }));

  }


  return {

    records: Array.from(records.values()),

    truncated

  };

}
