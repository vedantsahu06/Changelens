/**
 * Serialises an M1 — Blast Radius result for the Rovo agent.
 *
 * The full module result carries graph overlay paths, evidence registries
 * and internal identifiers that Rovo does not need. This serializer keeps
 * the evidence-backed conclusions in plain words, bounded in size, and
 * adds interpretation guidance so the agent does not present potential
 * impact as confirmed impact.
 *
 * Internal labels (finding categories such as "direct-blocker", the rule
 * set name, node IDs) are translated or dropped: Rovo tends to quote raw
 * labels verbatim to users.
 */

const LIMITS = {
  compactFindings: 8,
  findings: 20,
  workItems: 15,
  services: 15,
  footprint: 10,
  stakeholders: 10,
  text: 500
};


// Plain wording for impact severity. "unknown" means some sources could not
// be checked, never "safe".
const SEVERITY_WORDING = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Informational',
  unknown: 'Unknown (some sources could not be checked)'
};


// Plain wording for what kind of impact a finding describes.
const AREA_WORDING = {
  'direct-blocker': 'Work that must finish first (direct)',
  'transitive-blocker': 'Work that must finish first (indirect)',
  'direct-dependent': 'Work waiting on this change (direct)',
  'transitive-dependent': 'Work waiting on this change (indirect)',
  service: 'Service associated with this change',
  'dependent-service': 'Service that depends on an associated service',
  'code-footprint': 'Code linked to this change',
  documentation: 'Documentation that mentions this change',
  component: 'Jira component',
  release: 'Target release'
};


// How strongly the evidence supports a finding.
const BASIS_WORDING = {
  explicit: 'Explicit Jira link or field',
  inferred: 'Inferred through a linked incident',
  potential: 'Potential (label match or service dependency); not confirmed'
};


function clip(value, limit = LIMITS.text) {

  if (typeof value !== 'string') return value ?? null;

  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

}


function serializeFinding(finding) {

  return {
    title: clip(finding.title, 200),
    severity: SEVERITY_WORDING[finding.severity] || finding.severity || 'Unknown',
    area: AREA_WORDING[finding.category] || 'Other impact',
    basis: BASIS_WORDING[finding.classification] || 'Not stated',
    explanation: clip(finding.description)
  };

}


function serializeWorkItem(item) {

  return {
    key: item.key,
    summary: clip(item.summary, 200),
    status: item.status ?? 'Unknown',
    relationship: item.kind === 'depends-on' ? 'depends on' : 'blocks',
    direct: item.direct === true,
    path: Array.isArray(item.path) ? item.path.join(' → ') : null
  };

}


function serializeService(service) {

  return {
    name: service.name || 'Unnamed service',
    tier: service.tier ?? 'Unknown',
    basis: BASIS_WORDING[service.classification] || 'Not stated',
    linkedIncidents: service.incidentKeys || [],
    reachedThrough: service.propagatedFrom?.name || null,
    severity: SEVERITY_WORDING[service.severity] || 'Unknown'
  };

}


function describeCoverage(summary) {

  return summary?.coverage === 'complete'
    ? 'Complete for the sources ChangeLens collected.'
    : 'Partial. Some sources were incomplete; see limitations.';

}


const INTERPRETATION = [
  'Blast Radius only follows explicit "blocks" and "depends on" Jira links. ' +
    '"Relates to", "duplicates" and "clones" links are relationships, not ' +
    'dependencies, so they do not appear as blockers or dependent work.',
  'An impact rating of Unknown means some sources could not be checked. ' +
    'It never means the change is safe.',
  'Services marked Potential are not confirmed impacts.',
  'Zero blockers or dependents means none are linked in Jira, not that ' +
    'the change is isolated.'
];


/**
 * Compact form, embedded in the M0 context discovery result so Rovo always
 * has the blast radius headline without a second action call.
 */
export function serializeBlastRadiusSummaryForRovo(result) {

  if (!result) {
    return {
      module: 'M1',
      name: 'Blast Radius',
      available: false,
      reason: 'Blast Radius analysis did not run for this request.'
    };
  }

  if (!['completed', 'partial'].includes(result.status)) {
    return {
      module: 'M1',
      name: 'Blast Radius',
      available: false,
      reason:
        result.limitations?.[0]?.message ||
        'Blast Radius analysis could not be completed.'
    };
  }

  const summary = result.summary || {};

  return {
    module: 'M1',
    name: 'Blast Radius',
    available: true,
    overallImpact: SEVERITY_WORDING[summary.impactSeverity] || 'Unknown',
    coverage: describeCoverage(summary),
    counts: countsOf(summary),
    topFindings: (result.findings || [])
      .slice(0, LIMITS.compactFindings)
      .map(serializeFinding),
    limitations: (result.limitations || []).map(item => item.message),
    interpretation: INTERPRETATION,
    moreDetail:
      'For the full list of impacted work, services, code and ' +
      'stakeholders, run analyze-blast-radius yourself; do not ask the ' +
      'user to.'
  };

}


function countsOf(summary) {

  const total = group =>
    (group?.direct?.total || 0) + (group?.transitive?.total || 0);

  return {
    workThatMustFinishFirst: total(summary.blockers),
    workWaitingOnThisChange: total(summary.dependents),
    servicesInferred: summary.services?.inferred ?? 0,
    servicesPotential: summary.services?.potential ?? 0,
    tier1Services: summary.services?.critical ?? 0,
    linkedPullRequests: summary.footprint?.pullRequests ?? 0,
    repositories: summary.footprint?.repositories ?? 0,
    documentsMentioningChange: summary.footprint?.documents ?? 0,
    components: summary.footprint?.components ?? 0,
    unreleasedTargetReleases: summary.footprint?.unreleasedReleases ?? 0,
    stakeholders: summary.stakeholders ?? 0
  };

}


/**
 * Full form, returned by the analyze-blast-radius action.
 */
export function serializeBlastRadiusForRovo(result) {

  const summary = result?.summary || {};
  const data = result?.data || {};
  const footprint = data.footprint || {};

  const bounded = (items, limit) =>
    Array.isArray(items) ? items.slice(0, limit) : [];

  return {
    module: 'M1',
    name: 'Blast Radius',
    status: result?.status === 'completed' ? 'Complete' : 'Partial',
    rootIssueKey: summary.rootIssueKey ?? null,
    overallImpact: SEVERITY_WORDING[summary.impactSeverity] || 'Unknown',
    coverage: describeCoverage(summary),
    counts: countsOf(summary),

    findings: bounded(result?.findings, LIMITS.findings).map(serializeFinding),

    workThatMustFinishFirst:
      bounded(data.blockers, LIMITS.workItems).map(serializeWorkItem),

    workWaitingOnThisChange:
      bounded(data.dependents, LIMITS.workItems).map(serializeWorkItem),

    services: bounded(data.services, LIMITS.services).map(serializeService),

    // Repository identifiers are internal ARIs, so only the count (in
    // counts) is sent; pull requests are described by number and title.
    linkedPullRequests:
      bounded(footprint.pullRequests, LIMITS.footprint).map(pr => ({
        id: pr.displayId || null,
        title: clip(pr.title, 200),
        status: pr.status ?? null,
        linkedIssues: pr.linkedIssues || []
      })),

    documents: bounded(footprint.documents, LIMITS.footprint).map(doc => ({
      title: doc.title ?? null,
      url: doc.webUrl ?? null
    })),

    components: bounded(footprint.components, LIMITS.footprint).map(
      component => component.name ?? component
    ),

    targetReleases: bounded(footprint.releases, LIMITS.footprint).map(release => ({
      name: release.name ?? null,
      released: release.released === true,
      releaseDate: release.releaseDate ?? null
    })),

    stakeholders: bounded(data.stakeholders, LIMITS.stakeholders).map(person => ({
      name: person.displayName || 'Unknown user',
      issues: person.issueKeys || []
    })),

    limitations: (result?.limitations || []).map(item => item.message),

    interpretation: INTERPRETATION,

    decisionBoundary:
      'Blast Radius describes what could be affected. It is not a release ' +
      'approval or a risk sign-off.'
  };

}
