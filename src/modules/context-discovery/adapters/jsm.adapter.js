import api, { route } from "@forge/api";

import { extractText } from "../../../shared/utils/adf.js";

import { ServiceRegistryAdapter } from "./service-registry.adapter.js";
import { AssetsAdapter } from "./assets.adapter.js";

import { ServiceDependencyService } from "../services/service-dependency.service.js";

import { JsmRequestAdapter } from "./jsm-request.adapter.js";

import {
  IncidentEnrichmentService
} from '../services/incident-enrichment.service.js';

const INCIDENT_FIELDS = [
  "summary",
  "description",
  "issuetype",
  "project",
  "status",
  "priority",
  "resolution",
  "resolutiondate",
  "created",
  "updated",
  "labels",
  "assignee",
  "issuelinks",
];

export class JsmContextAdapter {
  async collect({ jiraContext, traversal, projectKey = "CLOPS" }) {
    const retrievedAt = new Date().toISOString();

    const warnings = [];

    const connectedKeys = new Set([
      jiraContext.issue.key,

      ...(traversal?.issues || []).map((issue) => issue.key).filter(Boolean),
    ]);

    const labels = (jiraContext.labels || [])
      .filter(
        (label) => typeof label === "string" && /^[a-zA-Z0-9_-]+$/.test(label),
      )
      .slice(0, 8);

    if (!/^[A-Z][A-Z0-9_-]*$/.test(projectKey)) {
      throw new Error("Invalid service project key.");
    }

    // Discover accessible incident field identifiers.
    const fieldResponse = await api
      .asUser()
      .requestJira(route`/rest/api/3/field`);

    let affectedServicesField = null;
    let severityField = null;

    if (fieldResponse.ok) {
      const fields = await fieldResponse.json();

      affectedServicesField = fields.find(
        (field) => field.name?.toLowerCase() === "affected services",
      );

      severityField = fields.find(
        (field) => field.name?.toLowerCase() === "severity",
      );
    } else {
      warnings.push({
        source: "jiraServiceManagement",
        code: "FIELD_DISCOVERY_FAILED",
        message: `Field discovery returned ${fieldResponse.status}`,
      });
    }

    const requestedFields = [
      ...INCIDENT_FIELDS,

      affectedServicesField?.id,
      severityField?.id,
    ].filter(Boolean);

    const jql = `
      project = "${projectKey}"
      AND issuetype = "[System] Incident"
      ORDER BY updated DESC
    `;

    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/search/jql`, {
        method: "POST",

        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },

        body: JSON.stringify({
          jql,
          fields: requestedFields,
          maxResults: 50,
        }),
      });

    if (!response.ok) {
      throw new Error(`Incident search failed: ${response.status}`);
    }

    const result = await response.json();

    const candidates = result.issues || [];

    const incidents = [];
    const services = new Map();

    for (const issue of candidates) {
      const fields = issue.fields || {};

      const relationships = (fields.issuelinks || []).map((link) => {
        const target = link.outwardIssue || link.inwardIssue;

        return {
          id: link.id,

          issueKey: target?.key || null,

          relationship: link.outwardIssue
            ? link.type?.outward
            : link.type?.inward,
        };
      });

      const linkedIssues = relationships
        .map((link) => link.issueKey)
        .filter((key) => connectedKeys.has(key));

      const matchedLabels = (fields.labels || []).filter((label) =>
        labels.includes(label),
      );

      const alreadyDiscovered = connectedKeys.has(issue.key);

      // Do not include unrelated incidents.
      if (
        !alreadyDiscovered &&
        linkedIssues.length === 0 &&
        matchedLabels.length === 0
      ) {
        continue;
      }

      const description =
        typeof fields.description === "string"
          ? fields.description
          : extractText(fields.description);

      const affectedServicesRaw = affectedServicesField
        ? fields[affectedServicesField.id]
        : null;

      const severityRaw = severityField ? fields[severityField.id] : null;

      const affectedServiceIds = [
        ...new Set(
          (Array.isArray(affectedServicesRaw) ? affectedServicesRaw : [])
            .map((service) => service?.id)
            .filter(
              (id) =>
                typeof id === "string" &&
                id.startsWith("ari:cloud:graph::service/"),
            ),
        ),
      ];

      for (const serviceId of affectedServiceIds) {
        const existing = services.get(serviceId);

        services.set(serviceId, {
          id: serviceId,

          type: "SERVICE",

          name: null,

          tier: null,

          metadataStatus: "identifier-only",

          affectedIncidentKeys: [
            ...new Set([...(existing?.affectedIncidentKeys || []), issue.key]),
          ],

          source: "jiraServiceManagement",
        });
      }

      incidents.push({
        id: issue.id,
        key: issue.key,
        type: "INCIDENT",

        summary: fields.summary,

        description: description || "",

        status: fields.status?.name || null,

        statusCategory: fields.status?.statusCategory?.key || null,

        priority: fields.priority?.name || null,

        resolution: fields.resolution?.name || null,

        resolvedAt: fields.resolutiondate || null,

        createdAt: fields.created || null,

        updatedAt: fields.updated || null,

        labels: fields.labels || [],

        projectKey: fields.project?.key || projectKey,

        assignee: fields.assignee
          ? {
              accountId: fields.assignee.accountId,

              displayName: fields.assignee.displayName,
            }
          : null,

        severity: severityRaw,

        affectedServices: affectedServicesRaw,

        affectedServiceIds,

        affectedServiceStatus: !affectedServicesField
          ? "unavailable"
          : affectedServicesRaw == null
            ? "unknown"
            : Array.isArray(affectedServicesRaw)
              ? "collected"
              : "unsupported-format",

        linkedIssues: Array.from(new Set(linkedIssues)),

        relationships,

        discovery: {
          alreadyDiscovered,
          matchedLabels,

          relationship:
            linkedIssues.length > 0
              ? "EXPLICIT_INCIDENT_LINK"
              : alreadyDiscovered
                ? "TRAVERSED_INCIDENT"
                : "POTENTIALLY_RELATED_INCIDENT",
        },
      });
    }

    const truncated = Boolean(result.nextPageToken || result.isLast === false);

    if (truncated) {
      warnings.push({
        source: "jiraServiceManagement",
        code: "PARTIAL_COLLECTION",
        message: "Additional incident search results are available.",
      });
    }

    if (!affectedServicesField) {
      warnings.push({
        source: "jiraServiceManagement",
        code: "SERVICE_FIELD_UNAVAILABLE",
        message: "Affected services field was not discovered.",
      });
    }

    // Hydrate discovered service metadata

    const registry = new ServiceRegistryAdapter();

    const discoveredServices = Array.from(services.values());

    const hydrationConcurrency = 3;

    for (let i = 0; i < discoveredServices.length; i += hydrationConcurrency) {
      const batch = discoveredServices.slice(i, i + hydrationConcurrency);

      const results = await Promise.all(
        batch.map(async (service) => {
          const metadata = await registry.fetchService(service.id);

          return {
            service,
            metadata,
          };
        }),
      );

      for (const { service, metadata } of results) {
        if (metadata.metadataStatus === "collected") {
          services.set(service.id, {
            ...service,
            ...metadata,

            type: "SERVICE",

            affectedIncidentKeys: service.affectedIncidentKeys,

            source: "jiraServiceManagement",
          });
        } else {
          services.set(service.id, {
            ...service,

            metadataStatus: metadata.metadataStatus,

            metadataError: metadata.error || null,
          });

          warnings.push({
            source: "jiraServiceManagement",

            code: "SERVICE_METADATA_UNAVAILABLE",

            message: `Service ${service.id}: ${
              metadata.error || "Metadata unavailable"
            }`,
          });
        }
      }
    }

    // Discover infrastructure dependencies.

    let serviceDependencies = {
      source: "assets",
      status: "not-collected",
      relationships: [],
      warnings: [],
      statistics: {
        registryObjects: 0,
        mappedObjects: 0,
        matchedServices: 0,
        unmatchedServices: 0,
        dependencies: 0,
      },
    };

    try {
      const dependencyService = new ServiceDependencyService({
        assetsAdapter: new AssetsAdapter(),
      });

      serviceDependencies = await dependencyService.discover(
        Array.from(services.values()),
      );

      for (const message of serviceDependencies.warnings) {
        warnings.push({
          source: "assets",
          code: "SERVICE_DEPENDENCY_PARTIAL",
          message,
        });
      }
    } catch (error) {
      serviceDependencies.status = "failed";

      serviceDependencies.warnings.push(error.message);

      warnings.push({
        source: "assets",
        code: "SERVICE_DEPENDENCY_DISCOVERY_FAILED",
        message: error.message,
      });
    }

   // Permanent native JSM incident enrichment.

const incidentEnrichmentService =
  new IncidentEnrichmentService({
    requestAdapter: new JsmRequestAdapter()
  });

const enrichmentConcurrency = 2;

for (
  let i = 0;
  i < incidents.length;
  i += enrichmentConcurrency
) {

  const batch = incidents.slice(
    i,
    i + enrichmentConcurrency
  );

  await Promise.all(
    batch.map(async incident => {

      try {

        incident.nativeJsm =
          await incidentEnrichmentService.enrich(
            incident
          );

        for (
          const warning of
          incident.nativeJsm.warnings || []
        ) {

          warnings.push({
            source: 'jiraServiceManagement',

            code: 'NATIVE_JSM_PARTIAL',

            message:
              `${incident.key}: ${
                warning.operation
              } — ${warning.message}`
          });

        }

      } catch (error) {

        incident.nativeJsm = {
          status: 'failed',
          error: error.message
        };

        warnings.push({
          source: 'jiraServiceManagement',

          code: 'INCIDENT_ENRICHMENT_FAILED',

          message:
            `${incident.key}: ${error.message}`
        });

      }
    })
  );
}

    return {
      source: "jiraServiceManagement",

      collectionMethod: "jira-rest",

      retrievedAt,

      status: warnings.length > 0 ? "partial" : "collected",

      incidents,
      services: Array.from(services.values()),
      serviceDependencies,

      coverage: {
        projectKey,
        truncated,

        affectedServicesFieldAvailable: Boolean(affectedServicesField),

        severityFieldAvailable: Boolean(severityField),

        nativeJsmRequestMetadata:
  incidents.some(
    incident => incident.nativeJsm?.request != null
  ),
      },

      statistics: {
        candidates: candidates.length,

        incidents: incidents.length,

        serviceDependencyCount: serviceDependencies.relationships.length,

        resolved: incidents.filter(
          (incident) => incident.statusCategory === "done",
        ).length,

        unresolved: incidents.filter(
          (incident) =>
            incident.statusCategory && incident.statusCategory !== "done",
        ).length,

        explicitlyLinked: incidents.filter(
          (incident) => incident.linkedIssues.length > 0,
        ).length,

        services: services.size,

        incidentsWithAffectedServices: incidents.filter(
          (incident) => incident.affectedServiceIds.length > 0,
        ).length,

        hydratedServices: Array.from(services.values()).filter(
          (service) => service.metadataStatus === "collected",
        ).length,

        unhydratedServices: Array.from(services.values()).filter(
          (service) => service.metadataStatus !== "collected",
        ).length,

        criticalServices: Array.from(services.values()).filter(
          (service) => Number(service.tier) === 1,
        ).length,

        nativeJsmCollected:
  incidents.filter(
    incident =>
      incident.nativeJsm?.status === 'collected'
  ).length,

nativeJsmPartial:
  incidents.filter(
    incident =>
      incident.nativeJsm?.status === 'partial'
  ).length,

nativeJsmFailed:
  incidents.filter(
    incident =>
      incident.nativeJsm?.status === 'failed'
  ).length,

totalSlaMetrics:
  incidents.reduce(
    (total, incident) =>
      total + (
        incident.nativeJsm
          ?.sla?.statistics?.totalMetrics || 0
      ),
    0
  ),

incidentsWithSlaBreaches:
  incidents.filter(
    incident =>
      (
        incident.nativeJsm
          ?.sla?.statistics?.breachedMetrics || 0
      ) > 0
  ).length,
      },

      warnings,
    };
  }
}
