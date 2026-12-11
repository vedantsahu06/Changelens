import api, { route } from "@forge/api";

import { extractText } from "../../../shared/utils/adf.js";

import { ServiceRegistryAdapter } from "./service-registry.adapter.js";
import { AssetsAdapter } from "./assets.adapter.js";

import { ServiceDependencyService } from "../services/service-dependency.service.js";

import { JsmRequestAdapter } from "./jsm-request.adapter.js";

import { mapWithConcurrency } from "../utils/concurrency.js";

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

const INCIDENT_ISSUE_TYPE = "[System] Incident";

const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;

// JQL clauses grow with every connected issue; this bound keeps the query
// well under Jira's limits (root + traversal limit of 20).
const MAX_SEARCH_KEYS = 25;

/**
 * Keys of the root issue's parent and subtasks. Jira returned them with the
 * root issue, so they exist and are visible to the user.
 */
function hierarchyKeys(jiraContext) {
  return [
    jiraContext.relationships?.parent?.key,
    ...(jiraContext.relationships?.subtasks || []).map((task) => task.key),
  ].filter(Boolean);
}

/**
 * Issue keys that are safe to reference in JQL: the root issue plus every
 * traversed issue that was actually retrieved. Issues that failed to load
 * may be invisible to the user, and JQL rejects keys it cannot see.
 */
export function selectSearchKeys(jiraContext, traversal) {
  const keys = [jiraContext.issue.key, ...hierarchyKeys(jiraContext)];

  for (const issue of traversal?.issues || []) {
    if (issue.collectionStatus === "collected") {
      keys.push(issue.key);
    }
  }

  return [...new Set(keys)]
    .filter((key) => typeof key === "string" && ISSUE_KEY_PATTERN.test(key))
    .slice(0, MAX_SEARCH_KEYS);
}

/**
 * Builds the JQL for incidents linked to any connected issue, being one of
 * the connected issues, or sharing one of the root issue's labels.
 */
export function buildTargetedIncidentJql(projectKey, keys, labels = []) {
  const conditions = keys.map((key) => `issue in linkedIssues("${key}")`);

  if (keys.length > 0) {
    conditions.push(`key in (${keys.map((key) => `"${key}"`).join(", ")})`);
  }

  if (labels.length > 0) {
    conditions.push(
      `labels in (${labels.map((label) => `"${label}"`).join(", ")})`,
    );
  }

  if (conditions.length === 0) {
    return buildRecentIncidentJql(projectKey);
  }

  return [
    `project = "${projectKey}"`,
    `issuetype = "${INCIDENT_ISSUE_TYPE}"`,
    `(${conditions.join(" OR ")})`,
  ].join(" AND ") + " ORDER BY updated DESC";
}

export function buildRecentIncidentJql(projectKey) {
  return `project = "${projectKey}" AND issuetype = "${INCIDENT_ISSUE_TYPE}" ORDER BY updated DESC`;
}

function searchIncidents(jql, fields) {
  return api
    .asUser()
    .requestJira(route`/rest/api/3/search/jql`, {
      method: "POST",

      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        jql,
        fields,
        maxResults: 50,
      }),
    });
}

export class JsmContextAdapter {
  async collect({ jiraContext, traversal, projectKey = "CLOPS" }) {
    const retrievedAt = new Date().toISOString();

    const warnings = [];

    const connectedKeys = new Set([
      jiraContext.issue.key,

      ...hierarchyKeys(jiraContext),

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

    // Search for incidents connected to this issue. The targeted query asks
    // Jira for incidents linked to any connected issue (or sharing a label),
    // so an explicitly linked incident is found however old it is. If Jira
    // rejects it (for example an issue became invisible mid-request), fall
    // back to the most recently updated incidents.
    const searchKeys = selectSearchKeys(jiraContext, traversal);

    const targetedJql = buildTargetedIncidentJql(
      projectKey,
      searchKeys,
      labels,
    );

    let searchStrategy = "targeted";

    let response = await searchIncidents(targetedJql, requestedFields);

    if (!response.ok) {
      warnings.push({
        source: "jiraServiceManagement",
        code: "TARGETED_SEARCH_FALLBACK",
        message: `Targeted incident search returned ${response.status}; using recent incidents instead.`,
      });

      searchStrategy = "recent";

      response = await searchIncidents(
        buildRecentIncidentJql(projectKey),
        requestedFields,
      );
    }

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

    const results = await mapWithConcurrency(
      discoveredServices,
      3,
      async (service) => ({
        service,
        metadata: await registry.fetchService(service.id),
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

// Enrichment results are written onto each incident and warnings are
// gathered per incident, then appended in incident order.
const enrichmentWarnings = await mapWithConcurrency(
  incidents,
  2,
  async incident => {
    const incidentWarnings = [];

    try {

      incident.nativeJsm =
        await incidentEnrichmentService.enrich(
          incident
        );

      for (
        const warning of
        incident.nativeJsm.warnings || []
      ) {

        incidentWarnings.push({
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

      incidentWarnings.push({
        source: 'jiraServiceManagement',

        code: 'INCIDENT_ENRICHMENT_FAILED',

        message:
          `${incident.key}: ${error.message}`
      });

    }

    return incidentWarnings;
  }
);

warnings.push(...enrichmentWarnings.flat());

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

        searchStrategy,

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
