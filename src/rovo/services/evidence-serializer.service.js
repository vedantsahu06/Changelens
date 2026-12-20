import {
  serializeBlastRadiusSummaryForRovo
} from './blast-radius-serializer.service.js';

import {
  serializeCodeIntelligenceForRovo
} from './code-intelligence-serializer.service.js';


const LIMITS = {

  description: 4000,

  documentContent: 3000,

  linkedIssues: 25,

  dependencies: 20,

  incidents: 15,

  services: 20,

  documents: 10,

  pullRequests: 20,

  historicalCandidates: 15

};


// Plain names for the context sources, so Rovo can explain coverage
// without quoting internal source identifiers.
const SOURCE_NAMES = {
  jira: 'Jira issue details',
  teamworkGraph: 'Teamwork Graph (people and teams)',
  issueGraph: 'Teamwork Graph (issue relationships)',
  dependencyTraversal: 'Linked Jira work (multi-hop)',
  confluence: 'Confluence documentation',
  developmentContext:
    "Development work from Jira's development panel (pull requests " +
    'from connected Bitbucket, GitHub or GitLab)',
  jiraServiceManagement: 'Jira Service Management incidents and services',
  historicalKnowledge: 'Historical Jira issues',
  bitbucket: 'Bitbucket repository code (read-only)',
  assets: 'Assets (service dependencies)',
  snapshotPersistence: 'Context storage',
  analysis: 'ChangeLens analysis'
};

const STATUS_WORDING = {
  collected: 'Collected',
  partial: 'Partly collected',
  unavailable: 'Unavailable',
  failed: 'Failed',
  'not-collected': 'Not collected',
  'not-required': 'Not required'
};


function sourceName(source) {

  if (typeof source !== 'string') return 'ChangeLens';

  const base = source.split('.')[0];

  return SOURCE_NAMES[source] || SOURCE_NAMES[base] || source;

}


function stripInternalIds(value) {

  if (typeof value !== 'string') return value;

  return value
    .replace(/ari:[A-Za-z0-9:._/-]+/g, 'a linked resource')
    .replace(/\bHTTP\s+[1-5]\d{2}\b/g, 'an unavailable response');

}


function safeIssueReference(reference) {

  if (!reference || typeof reference !== 'object') return reference;

  return {
    key: reference.key,
    summary: reference.summary ?? null,
    status: reference.status ?? null,
    issueType: reference.issueType ?? null,
    priority: reference.priority ?? null
  };

}


/**
 * Coverage per source in plain words. Placeholder sources that ChangeLens
 * never collects directly (status "not_integrated") are left out: code
 * context comes from Jira's development panel, so a missing direct
 * Bitbucket connection is not a gap.
 */
function describeSourceCoverage(sources) {

  return Object.entries(sources || {})
    .filter(([, source]) =>
      source?.status && source.status !== 'not_integrated'
    )
    .map(([name, source]) => ({
      source: sourceName(name),
      status: STATUS_WORDING[source.status] || source.status
    }));

}


/**
 * Explains the infrastructure result. Services are found through the
 * "Affected services" field of incidents linked to the change, so no
 * services usually means no such incidents, not a collection failure.
 */
function describeInfrastructure(operational, services) {

  if (!operational) {
    return 'Incident and service context could not be collected, so ' +
      'associated services are unknown.';
  }

  if (!services || services.length === 0) {
    return (operational.incidents || []).length === 0
      ? 'No services were identified because no incidents linked to this ' +
        'change or its connected work were found.'
      : 'No services were identified because the linked incidents do not ' +
        'list affected services.';
  }

  const dependencyStatus =
    operational.serviceDependencies?.status;

  return dependencyStatus === 'collected'
    ? 'Services and their Assets dependencies were collected.'
    : 'Services were identified from incidents; their dependencies in ' +
      'Assets could not be fully collected.';

}


function describeIncidentSearch(operational) {

  if (!operational) return null;

  const coverage = operational.coverage || {};

  const types = Array.isArray(coverage.incidentIssueTypes) &&
    coverage.incidentIssueTypes.length > 0
    ? coverage.incidentIssueTypes.join(', ')
    : 'incident';

  const scope = coverage.projectKey
    ? `project ${coverage.projectKey}`
    : 'all projects you can access';

  return `Searched issues of type ${types} in ${scope} that are linked to this ` +
    'change or its connected work, share its labels, or are named in its ' +
    'documentation (for example the incident a postmortem reviews). ' +
    'Incidents found only through documentation are potentially related, ' +
    'not linked.';

}


function truncateText(value, limit) {

  if (typeof value !== 'string') {
    return null;
  }

  if (value.length <= limit) {
    return value;
  }

  return value.slice(0, limit) +
    ' [Content truncated]';

}


function boundedArray(value, limit) {

  return Array.isArray(value)
    ? value.slice(0, limit)
    : [];

}


export class RovoEvidenceSerializer {

  /**
   * @param {object} snapshot M0 context snapshot.
   * @param {object} [options]
   * @param {object} [options.blastRadius] M1 module result for the same
   *        snapshot. When given, its headline is embedded so Rovo has the
   *        blast radius without a second action call.
   */
  serialize(snapshot, { blastRadius } = {}) {

    const context =
      snapshot?.context || {};


    const jira = context.jira;

    const traversal =
      context.dependencyTraversal;

    const operational =
      context.jiraServiceManagement;

    const development =
      context.developmentContext;

    const confluence =
      context.confluence;

    const historical =
      context.historicalKnowledge;

    const codeContext = context.codeContext || null;


    const limitations = [];


    function collectBounded(
      name,
      records,
      limit
    ) {

      if (!Array.isArray(records)) {
        return null;
      }

      if (records.length > limit) {

        limitations.push({

          type: 'RECORD_LIMIT',

          category: name,

          available: records.length,

          included: limit

        });

      }

      return boundedArray(records, limit);

    }


    const linkedIssues = collectBounded(

      'linkedIssues',

      jira?.relationships?.linkedIssues,

      LIMITS.linkedIssues

    );


    const dependencies = collectBounded(

      'dependencyTraversal',

      traversal?.issues,

      LIMITS.dependencies

    );


    const incidents = collectBounded(

      'incidents',

      operational?.incidents,

      LIMITS.incidents

    );


    const services = collectBounded(

      'services',

      operational?.services,

      LIMITS.services

    );


    const documents = collectBounded(

      'documents',

      confluence?.documents,

      LIMITS.documents

    );


    const pullRequests = collectBounded(

      'pullRequests',

      development?.pullRequests,

      LIMITS.pullRequests

    );


    const historicalCandidates = collectBounded(

      'historicalCandidates',

      historical?.candidates,

      LIMITS.historicalCandidates

    );


    return {

      module: 'M0',

      schemaVersion: '1.0.0',

      collectedAt:
        new Date().toISOString(),


      issue: jira?.issue
        ? {

            key: jira.issue.key,

            summary: jira.issue.summary,

            status: jira.issue.status,

            priority: jira.issue.priority,

            description: truncateText(

              jira.issue.description,

              LIMITS.description

            ),

            labels: jira.labels,

            assignee:
              jira.people?.assignee?.displayName

          }
        : null,


      relationships:
        linkedIssues?.map(link => ({

          type: link.type,

          relationship: link.relationship,

          direction: link.direction,

          target: safeIssueReference(link.target)

        })) ?? null,


      dependencyTraversal: traversal
        ? {

            status: traversal.status,

            statistics: traversal.statistics,

            issues: dependencies?.map(issue => ({

              key: issue.key,

              summary: issue.summary,

              status: issue.status,

              statusCategory:
                issue.statusCategory,

              depth: issue.depth,

              path: issue.path,

              collectionStatus:
                issue.collectionStatus

            })) ?? null,

            warnings: traversal.warnings

          }
        : null,


      operationalContext: operational
        ? {

            status: operational.status,

            searchScope:
              describeIncidentSearch(operational),

            statistics: operational.statistics,

            incidents: incidents?.map(
              incident => ({

                key: incident.key,

                summary: incident.summary,

                status: incident.status,

                statusCategory:
                  incident.statusCategory,

                priority: incident.priority,

                severity: incident.severity,

                resolution: incident.resolution,

                description: truncateText(

                  incident.description,

                  LIMITS.description

                ),

                affectedServiceCount:
                  (incident.affectedServiceIds || []).length,

                discovery: incident.discovery
                  ? {
                      relationship: {
                        EXPLICIT_INCIDENT_LINK: 'Explicitly linked to the change',
                        TRAVERSED_INCIDENT: 'Reached through connected work',
                        POTENTIALLY_RELATED_INCIDENT: 'Potentially related (label or documentation match)'
                      }[incident.discovery.relationship] || 'Potentially related',
                      mentionedInDocuments: incident.discovery.mentionedInDocuments || [],
                      matchedLabels: incident.discovery.matchedLabels || [],
                      alreadyDiscovered: Boolean(incident.discovery.alreadyDiscovered)
                    }
                  : null,

                slaStatistics:
                  incident.nativeJsm
                    ?.sla?.statistics,

                nativeJsmStatus:
                  incident.nativeJsm?.status

              })
            ) ?? null

          }
        : null,


      infrastructure: operational
        ? {

            services: services?.map(
              service => ({

                name: service.name || 'Unnamed service',

                tier: service.tier ?? null,

                metadataStatus: {
                  collected: 'Service details collected',
                  unavailable: 'Service details unavailable',
                  failed: 'Service details unavailable',
                  'identifier-only': 'Service details not loaded'
                }[service.metadataStatus] || 'Service details not loaded',

                affectedIncidentKeys:
                  service.affectedIncidentKeys

              })
            ) ?? null,

            relationships:
              operational.serviceDependencies
                ?.relationships
                ?.map(relationship => ({
                  source: relationship.sourceName || 'A service',
                  dependsOn: relationship.targetName || 'another service'
                })) ?? null,

            status:
              operational.serviceDependencies
                ?.status ?? 'unknown',

            explanation:
              describeInfrastructure(operational, services)

          }
        : null,


      development: development
        ? {

            status: development.status,

            source:
              "Jira's development panel through Teamwork Graph. It " +
              'includes pull requests from any Bitbucket, GitHub or ' +
              'GitLab repository connected to Jira.',

            explanation:
              (development.pullRequests || []).length === 0
                ? 'No pull requests are linked to this issue, its parent, ' +
                  'subtasks or connected work. Code changes may not have ' +
                  'started, or commits may not reference the issue key.'
                : null,

            statistics: development.statistics,

            pullRequests: pullRequests?.map(
              pr => ({

                displayId: pr.displayId,

                title: pr.title,

                status: pr.status,

                linkedIssues: pr.linkedIssues,

                provider: pr.provider?.name,

                url: pr.url,

                reviewers: pr.reviewers ?? null,

                description: truncateText(

                  pr.description,

                  LIMITS.description

                )

              })
            ) ?? null

          }
        : null,


      documentation: confluence
        ? {

            status: confluence.status,

            reason: stripInternalIds(confluence.reason ?? null),

            searchCoverage:
              confluence.search
                ? {
                    searchedTerms: confluence.search.terms ?? [],
                    matchingPages:
                      confluence.search.totalMatches ?? null,
                    pagesRead:
                      (confluence.documents || []).length,
                    note: confluence.search.truncated
                      ? 'More pages matched than were read. The most ' +
                        'relevant pages (explicitly linked or mentioning ' +
                        'the issue first) were read.'
                      : null
                  }
                : null,

            documents: documents?.map(
              document => ({

                title: document.title,

                relationship:
                  document.relationship,

                matchedTerms:
                  document.matchedTerms,

                webUrl: document.webUrl,

                content: truncateText(

                  document.content,

                  LIMITS.documentContent

                )

              })
            ) ?? null

          }
        : null,


      historicalKnowledge: historical
        ? {

            status: historical.status,

            candidates:
              historicalCandidates?.map(
                candidate => ({

                  key: candidate.key,

                  summary: candidate.summary,

                  status: candidate.status,

                  resolution: candidate.resolution,

                  description: truncateText(

                    candidate.description,

                    LIMITS.description

                  ),

                  retrievalEvidence:
                    candidate.retrievalEvidence,

                  relationship:
                    'POTENTIALLY_RELATED_HISTORICAL_ISSUE'

                })
              ) ?? null

          }
        : null,


      validation: {

        status:
          snapshot?.validation?.status,

        graphIntegrity:
          snapshot?.validation?.graphIntegrity,

        statistics:
          snapshot?.validation?.statistics,

        warnings:
          snapshot?.validation?.warnings

      },


      sourceCoverage:
        describeSourceCoverage(snapshot?.sources),

      collectionWarnings:
        (snapshot?.warnings || []).map(warning => ({
          source: sourceName(warning?.source),
          message: stripInternalIds(warning?.message ?? warning?.code ?? null)
        })),

      serializationLimitations: limitations,


      blastRadius: blastRadius === undefined
        ? undefined
        : serializeBlastRadiusSummaryForRovo(blastRadius),


      codeIntelligence: serializeCodeIntelligenceForRovo(codeContext, {
        compact: true
      }),


      // Which ChangeLens modules exist and how to get their results. These
      // statuses are accurate for this release; Rovo previously reported
      // M1 and M2 as "not integrated" because this was hard-coded.
      analyticalCapabilities: {

        contextDiscovery: 'Included in this result.',

        // Phrased as instructions to the agent: Rovo used to tell users
        // that M2 "requires a separate call" instead of making it.
        blastRadius: blastRadius
          ? 'Included in this result (blastRadius). For full impact ' +
            'detail, run analyze-blast-radius yourself.'
          : 'Not included. Run analyze-blast-radius yourself when ' +
            'impact matters.',

        incidentMemory:
          'Not included in this result. Run analyze-incident-memory ' +
          'yourself before answering about missing information, risk, ' +
          'past failures, incidents or postmortems. Do not tell the user ' +
          'it requires a separate call.',

        governance: 'Not included. Run analyze-governance for requirements, approvals and evidence.',

        remediation:
          'Not included in this result. Run analyze-remediation ' +
          'yourself when the user asks what to do about the risks, how ' +
          'to fix or mitigate them, which strategy to use or what must ' +
          'happen before release.',

        releaseConfidence: 'Not included. Run assess-release-confidence for the readiness verdict.',

        codeIntelligence: codeContext
          ? 'Included in codeIntelligence when Bitbucket is authorized. Run get-bitbucket-change-evidence (or analyze-code-intelligence) for a bounded, detailed read-only view.'
          : 'No authorized Bitbucket code context is included. Run get-bitbucket-change-evidence (or analyze-code-intelligence) or explain that no Bitbucket repository is connected/associated.'

      },


      decisionBoundary:
        'Context discovery is not a release readiness assessment.'

    };

  }

}