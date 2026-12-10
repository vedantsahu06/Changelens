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

  serialize(snapshot) {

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

          target: link.target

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

                affectedServiceIds:
                  incident.affectedServiceIds,

                discovery: incident.discovery,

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

                id: service.id,

                name: service.name,

                tier: service.tier,

                metadataStatus:
                  service.metadataStatus,

                affectedIncidentKeys:
                  service.affectedIncidentKeys

              })
            ) ?? null,

            relationships:
              operational.serviceDependencies
                ?.relationships ?? null,

            status:
              operational.serviceDependencies
                ?.status ?? 'unknown'

          }
        : null,


      development: development
        ? {

            status: development.status,

            statistics: development.statistics,

            pullRequests: pullRequests?.map(
              pr => ({

                id: pr.id,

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

            documents: documents?.map(
              document => ({

                id: document.id,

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


      sources: snapshot?.sources,

      collectionWarnings: snapshot?.warnings,

      serializationLimitations: limitations,


      analyticalCapabilities: {

        contextDiscovery: 'available',

        blastRadius: 'not_integrated',

        incidentMemory: 'not_integrated',

        governance: 'not_integrated',

        remediation: 'not_integrated',

        releaseConfidence: 'not_integrated'

      },


      decisionBoundary:
        'Context discovery is not a release readiness assessment.'

    };

  }

}