import { route } from "@forge/api";

import { extractText } from "../../../shared/utils/adf.js";
import { jiraRequest } from "../../../shared/utils/forge-request.js";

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
 * Quotes a value for use inside JQL double quotes.
 */
function jqlQuote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * JQL clause restricting results to the incident issue type(s).
 */
function incidentTypeClause(incidentTypes) {
  const types = incidentTypes.length > 0 ? incidentTypes : [INCIDENT_ISSUE_TYPE];

  return types.length === 1
    ? `issuetype = ${jqlQuote(types[0])}`
    : `issuetype in (${types.map(jqlQuote).join(", ")})`;
}

/**
 * Builds the JQL for incidents linked to any connected issue, being one of
 * the connected issues, or sharing one of the root issue's labels.
 *
 * Incidents usually live in a separate Jira Service Management project
 * (for example "ITO" or "OPS"), so the search is NOT limited to a project
 * unless a project key is given explicitly. The issue type and the link,
 * key or label conditions keep it targeted.
 */
export function buildTargetedIncidentJql(
  projectKey,
  keys,
  labels = [],
  incidentTypes = [INCIDENT_ISSUE_TYPE],
) {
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
    return buildRecentIncidentJql(projectKey, incidentTypes);
  }

  return [
    ...(projectKey ? [`project = "${projectKey}"`] : []),
    incidentTypeClause(incidentTypes),
    `(${conditions.join(" OR ")})`,
  ].join(" AND ") + " ORDER BY updated DESC";
}

export function buildRecentIncidentJql(
  projectKey,
  incidentTypes = [INCIDENT_ISSUE_TYPE],
) {
  return [
    ...(projectKey ? [`project = "${projectKey}"`] : []),
    incidentTypeClause(incidentTypes),
  ].join(" AND ") + " ORDER BY updated DESC";
}

/**
 * Finds the incident issue type names visible to the user.
 *
 * Jira Service Management names its incident type "[System] Incident", but
 * sites also use a plain "Incident" type. Querying a type that does not
 * exist makes JQL fail, so the names are discovered first.
 *
 * Returns { types, discovered }. When discovery itself fails, the standard
 * JSM type is assumed so incident search still runs.
 */
export async function discoverIncidentTypes(
  requestJira = null,
) {
  try {
    const response = await jiraRequest({
      path: route`/rest/api/3/issuetype`,
      requester: requestJira
    });

    if (!response.ok) {
      return { types: [INCIDENT_ISSUE_TYPE], discovered: false };
    }

    const issueTypes = await response.json();

    const types = [
      ...new Set(
        (Array.isArray(issueTypes) ? issueTypes : [])
          .map((type) => type?.name)
          .filter(
            (name) =>
              typeof name === "string" &&
              /\bincident\b/i.test(name) &&
              // Post-incident reviews are documents about incidents.
              !/post[\s-]?incident|review/i.test(name),
          ),
      ),
    ].sort();

    return { types, discovered: true };
  } catch {
    return { types: [INCIDENT_ISSUE_TYPE], discovered: false };
  }
}

function searchIncidents(jql, fields) {
  return jiraRequest({
    path: route`/rest/api/3/search/jql`,
    idempotent: true,
    options: {
      method: "POST",

      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        jql,
        fields,
        maxResults: 30,
      }),
    }
  });
}

// Bounds for incidents found through documentation mentions.
const MAX_DOCUMENT_MENTIONS = 8;
const MAX_MENTION_DOCUMENTS = 10;

// Native JSM enrichment makes three product requests per incident. Bound
// the fan-out so a busy project cannot exhaust the M0 invocation budget.
const MAX_ENRICHED_INCIDENTS = 12;
const MENTIONED_KEY_PATTERN = /\b[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,6}\b/g;

/**
 * Issue keys mentioned in the Confluence pages M0 found for the change,
 * mapped to the titles of the pages that mention them.
 *
 * Postmortems usually reference the incident they review (for example
 * "ITO-221") without the incident being linked to the Jira change. Those
 * incidents are relevant history, so they are fetched as potentially
 * related incidents. Keys already covered by the linked-incident search
 * are skipped.
 */
export function collectDocumentMentions(documents, excludedKeys) {
  const mentions = new Map();

  for (const document of (documents || []).slice(0, MAX_MENTION_DOCUMENTS)) {
    const text = `${document?.title || ""} ${document?.content || ""}`;

    for (const key of new Set(text.match(MENTIONED_KEY_PATTERN) || [])) {
      if (excludedKeys.has(key) || !ISSUE_KEY_PATTERN.test(key)) continue;

      if (!mentions.has(key)) {
        if (mentions.size >= MAX_DOCUMENT_MENTIONS) continue;
        mentions.set(key, []);
      }

      const title = document?.title || "Untitled page";

      if (!mentions.get(key).includes(title)) mentions.get(key).push(title);
    }
  }

  return mentions;
}

/**
 * Reads one issue by key as the current user. Returns null when the issue
 * does not exist or cannot be seen (a page may mention any key).
 */
async function fetchIssue(key, fields) {
  try {
    const response = await jiraRequest({
      path: route`/rest/api/3/issue/${key}?fields=${fields.join(",")}`,
      options: { headers: { Accept: "application/json" } }
    });

    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export class JsmContextAdapter {
  /**
   * @param {object} input
   * @param {string|null} [input.projectKey] Optional service project to
   *        limit the incident search to. By default every project the user
   *        can see is searched.
   * @param {Array} [input.documents] Confluence pages M0 found for the
   *        change; incidents they mention are included as potentially
   *        related incidents.
   */
  async collect({
    jiraContext,
    traversal,
    projectKey = null,
    documents = [],
  }) {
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

    if (projectKey !== null && !/^[A-Z][A-Z0-9_-]*$/.test(projectKey)) {
      throw new Error("Invalid service project key.");
    }

    // Discover accessible incident field identifiers.
    const fieldResponse = await jiraRequest({
      path: route`/rest/api/3/field`
    });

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

    const incidentTypeDiscovery = await discoverIncidentTypes();

    const incidentTypes = incidentTypeDiscovery.types;

    let searchStrategy = "targeted";

    let response = null;

    if (incidentTypes.length === 0) {
      // No incident type exists on this site, so there is nothing to
      // search; reporting it is more accurate than a failed query.
      searchStrategy = "not-searched";

      warnings.push({
        source: "jiraServiceManagement",
        code: "INCIDENT_TYPE_UNAVAILABLE",
        message:
          "No incident issue type is visible on this site, so incidents could not be searched.",
      });
    } else {
      const targetedJql = buildTargetedIncidentJql(
        projectKey,
        searchKeys,
        labels,
        incidentTypes,
      );

      response = await searchIncidents(targetedJql, requestedFields);

      if (!response.ok) {
        warnings.push({
          source: "jiraServiceManagement",
          code: "TARGETED_SEARCH_FALLBACK",
          message:
            "The targeted incident search was rejected; recent incidents were checked instead.",
        });

        searchStrategy = "recent";

        response = await searchIncidents(
          buildRecentIncidentJql(projectKey, incidentTypes),
          requestedFields,
        );
      }

      if (!response.ok) {
        throw new Error(`Incident search failed: ${response.status}`);
      }
    }

    const result = response ? await response.json() : { issues: [] };

    const candidates = [...(result.issues || [])];

    // Incidents mentioned in the change's documentation (for example the
    // incident a postmortem reviews) but not linked in Jira.
    const documentMentions =
      incidentTypes.length > 0
        ? collectDocumentMentions(
            documents,
            new Set([
              ...connectedKeys,
              ...candidates.map((issue) => issue.key),
            ]),
          )
        : new Map();

    const isIncidentType = (issue) =>
      incidentTypes.includes(issue?.fields?.issuetype?.name);

    const mentionedIssues = await mapWithConcurrency(
      Array.from(documentMentions.keys()),
      3,
      (key) => fetchIssue(key, requestedFields),
    );

    for (const issue of mentionedIssues) {
      if (issue?.key && isIncidentType(issue)) candidates.push(issue);
    }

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

      const mentionedInDocuments = documentMentions.get(issue.key) || [];

      // Do not include unrelated incidents.
      if (
        !alreadyDiscovered &&
        linkedIssues.length === 0 &&
        matchedLabels.length === 0 &&
        mentionedInDocuments.length === 0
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

        projectKey: fields.project?.key || projectKey || null,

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
          mentionedInDocuments,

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

// Enrich the most relevant incidents first (explicitly linked, then
// traversed, then documentation mentions), bounded to avoid a large
// request fan-out during M0 discovery.
const enrichmentPriority = incident => {
  const relationship = incident?.discovery?.relationship;
  if (relationship === 'EXPLICIT_INCIDENT_LINK') return 0;
  if (relationship === 'TRAVERSED_INCIDENT') return 1;
  return 2;
};
const enrichmentTargets = [...incidents]
  .map((incident, index) => ({ incident, index }))
  .sort((left, right) =>
    enrichmentPriority(left.incident) - enrichmentPriority(right.incident) ||
    left.index - right.index
  )
  .slice(0, MAX_ENRICHED_INCIDENTS)
  .map(entry => entry.incident);

if (incidents.length > MAX_ENRICHED_INCIDENTS) {
  warnings.push({
    source: 'jiraServiceManagement',
    code: 'INCIDENT_ENRICHMENT_LIMIT_REACHED',
    message: 'Additional incidents were listed without native JSM request, SLA and status enrichment.'
  });
}

// Enrichment results are written onto each incident and warnings are
// gathered per incident, then appended in incident order.
const enrichmentWarnings = await mapWithConcurrency(
  enrichmentTargets,
  3,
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
        incidentIssueTypes: incidentTypes,
        incidentTypesDiscovered: incidentTypeDiscovery.discovered,
        truncated,

        nativeJsmEnriched: enrichmentTargets.length,

        nativeJsmEnrichmentLimit: MAX_ENRICHED_INCIDENTS,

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

        mentionedInDocumentation: incidents.filter(
          (incident) =>
            incident.linkedIssues.length === 0 &&
            incident.discovery.mentionedInDocuments.length > 0,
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
