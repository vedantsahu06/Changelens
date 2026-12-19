/**
 * M1 — Blast Radius Analysis.
 *
 * Determines what could be affected by the engineering change described
 * by the root Jira issue, using ONLY the M0 context snapshot. It makes no
 * network calls and never modifies the snapshot.
 *
 * What it identifies:
 *   - Direct and transitive prerequisites (blockers / dependencies) of
 *     the change, following explicit Jira blocking/dependency links.
 *   - Direct and transitive dependents (work waiting on the change).
 *   - Services associated with the change through operational incidents
 *     (inferred) or label matches (potential), and services that depend
 *     on them according to Assets (potential, propagated).
 *   - The change footprint: pull requests, repositories, documents that
 *     explicitly mention the change, components and target releases.
 *
 * Every finding references the evidence it is based on and is labelled
 * "explicit", "inferred" or "potential" so derived impact is never
 * presented as fact. Missing or incomplete source data is reported as a
 * limitation and yields "unknown" severities, never a safe result.
 *
 * Sharing an assignee is never treated as a dependency: people are only
 * reported as stakeholders of work that is already in the blast radius.
 */

import {
  createModuleResult,
  MODULE_STATUS
} from '../../shared/contracts/module-result.js';

import {
  classifyDependencyLink,
  DEPENDENCY_KIND
} from './rules/link-semantics.js';

import {
  WORK_STATE,
  resolveWorkState,
  prerequisiteSeverity,
  dependentSeverity,
  parseServiceTier,
  serviceSeverity,
  severitySortKey,
  overallSeverity
} from './rules/severity-rules.js';

import { buildCodeImpact } from '../code-intelligence/services/code-impact.service.js';


export const BLAST_RADIUS_ANALYSIS_VERSION = '1.0.0';

export const BLAST_RADIUS_RULE_SET = 'm1-deterministic-v1';


// Graph relationship types that may connect two consecutive entities on
// an impact path. Used to resolve overlay edges in the M0 graph.
const HOP_TYPES = Object.freeze({
  ISSUE_TO_ISSUE: ['ISSUE_LINK'],
  ISSUE_TO_INCIDENT: [
    'ISSUE_LINK',
    'LINKED_INCIDENT',
    'POTENTIALLY_RELATED_INCIDENT'
  ],
  INCIDENT_TO_SERVICE: ['AFFECTS_SERVICE'],
  SERVICE_TO_SERVICE: ['DEPENDS_ON'],
  ISSUE_TO_PULL_REQUEST: ['LINKED_PULL_REQUEST'],
  PULL_REQUEST_TO_REPOSITORY: ['PART_OF_REPOSITORY'],
  ISSUE_TO_DOCUMENT: ['DOCUMENT_MENTIONS_ISSUE'],
  ISSUE_TO_COMPONENT: ['HAS_COMPONENT'],
  ISSUE_TO_RELEASE: ['TARGETS_RELEASE']
});

// Incident discovery relationships produced by the M0 JSM adapter.
const INFERRED_INCIDENT_RELATIONSHIPS = new Set([
  'EXPLICIT_INCIDENT_LINK',
  'TRAVERSED_INCIDENT'
]);


// M0 graph node identifiers (see graph-builder.js).
const nodeId = {
  issue: key => `issue:${key}`,
  service: id => `service:${id}`,
  pullRequest: id => `external:${id}`,
  repository: id => `repository:${id}`,
  document: id => `document:confluence:${id}`,
  component: id => `component:${id}`,
  release: id => `release:${id}`
};


/**
 * Runs the blast radius analysis.
 *
 * @param {object} input
 * @param {object} input.snapshot   Validated M0 context snapshot.
 * @param {string} input.snapshotId Identifier of that snapshot.
 * @param {object} [input.metadata] Extra execution metadata.
 * @returns {object} Module result following the shared contract.
 */
export function analyzeBlastRadius({
  snapshot,
  snapshotId,
  metadata = {}
}) {

  const rootKey = snapshot?.context?.jira?.issue?.key;

  if (!rootKey) {
    throw new Error(
      'Blast radius analysis requires a snapshot with a root Jira issue.'
    );
  }

  const context = snapshot.context;
  const jira = context.jira;
  const traversal = context.dependencyTraversal || null;
  const operational = context.jiraServiceManagement || null;

  const evidence = createEvidenceRegistry();
  const limitations = [];
  const findings = [];

  // Impact paths, later resolved against the M0 graph for the overlay.
  const paths = [];

  // Code-level impact is optional M0 evidence; older snapshots have no
  // codeContext and continue through the existing Jira-centric analysis.
  const codeImpact = buildCodeImpact(snapshot);
  const codeContext = context.codeContext || null;


  // ------------------------------------------------------------------
  // 1. Work items and explicit Jira links
  // ------------------------------------------------------------------

  const issues = collectIssues(jira, traversal);

  const issueInfo = key =>
    issues.get(key) || { key, collectionStatus: 'missing' };

  const stateOf = key => resolveWorkState(issueInfo(key));

  const dependencies = collectLinks(rootKey, jira, traversal)
    .map(link => {
      const dependency = classifyDependencyLink(link);

      return dependency ? { ...dependency, link } : null;
    })
    .filter(Boolean);


  // ------------------------------------------------------------------
  // 2. Prerequisites (upstream) and dependents (downstream)
  // ------------------------------------------------------------------

  const upstream = walkDependencies(
    rootKey,
    dependencies,
    dependency => dependency.dependentKey,
    dependency => dependency.prerequisiteKey
  );

  const downstream = walkDependencies(
    rootKey,
    dependencies,
    dependency => dependency.prerequisiteKey,
    dependency => dependency.dependentKey
  );

  const blockers = upstream.map(entry => {
    const issue = issueInfo(entry.key);
    const state = stateOf(entry.key);

    const chainResolved = entry.pathKeys
      .slice(1, -1)
      .some(key => stateOf(key) === WORK_STATE.RESOLVED);

    return {
      ...describeWorkItem(issue, entry),
      state,
      chainResolved,
      severity: prerequisiteSeverity({
        state,
        hops: entry.hops,
        chainResolved
      })
    };
  });

  const dependents = downstream.map(entry => {
    const issue = issueInfo(entry.key);
    const state = stateOf(entry.key);

    return {
      ...describeWorkItem(issue, entry),
      state,
      severity: dependentSeverity({
        state,
        hops: entry.hops
      })
    };
  });


  for (const blocker of blockers) {
    const evidenceRefs = [
      ...blocker.links.map(link => evidence.addJiraLink(link)),
      evidence.addIssueStatus(issueInfo(blocker.key))
    ];

    const pathId = addDependencyPath(paths, {
      id: `prerequisite:${blocker.key}`,
      kind: 'prerequisite',
      pathKeys: blocker.path,
      links: blocker.links
    });

    if (!blocker.severity) continue;

    const noun =
      blocker.kind === DEPENDENCY_KIND.DEPENDS_ON
        ? 'dependency'
        : 'blocker';

    findings.push({
      id: `m1:prerequisite:${blocker.key}`,
      category: blocker.direct
        ? 'direct-blocker'
        : 'transitive-blocker',
      classification: 'explicit',
      severity: blocker.severity,
      title:
        `${blocker.direct ? 'Direct' : 'Transitive'} ${noun}: ` +
        withSummary(blocker.key, blocker.summary),
      description: describePrerequisite(blocker, rootKey),
      entityIds: blocker.path.map(nodeId.issue),
      pathId,
      evidenceRefs
    });
  }


  for (const dependent of dependents) {
    const evidenceRefs = [
      ...dependent.links.map(link => evidence.addJiraLink(link)),
      evidence.addIssueStatus(issueInfo(dependent.key))
    ];

    const pathId = addDependencyPath(paths, {
      id: `dependent:${dependent.key}`,
      kind: 'dependent',
      pathKeys: dependent.path,
      links: dependent.links
    });

    if (!dependent.severity) continue;

    findings.push({
      id: `m1:dependent:${dependent.key}`,
      category: dependent.direct
        ? 'direct-dependent'
        : 'transitive-dependent',
      classification: 'explicit',
      severity: dependent.severity,
      title:
        `${dependent.direct ? 'Directly' : 'Transitively'} dependent work: ` +
        withSummary(dependent.key, dependent.summary),
      description: describeDependent(dependent, rootKey),
      entityIds: dependent.path.map(nodeId.issue),
      pathId,
      evidenceRefs
    });
  }


  // ------------------------------------------------------------------
  // 3. Services (inferred through incidents, propagated through Assets)
  // ------------------------------------------------------------------

  const services = analyzeServices({
    rootKey,
    operational,
    issueInfo,
    evidence,
    paths
  });

  for (const service of services) {
    findings.push({
      id: `m1:service:${service.id}`,
      category: service.propagatedFrom
        ? 'dependent-service'
        : 'service',
      classification: service.classification,
      severity: service.severity,
      title: describeServiceTitle(service),
      description: describeService(service),
      entityIds: service.pathNodeIds,
      pathId: service.pathId,
      evidenceRefs: service.evidenceRefs
    });
  }


  // ------------------------------------------------------------------
  // 4. Change footprint (code, documentation, components, releases)
  // ------------------------------------------------------------------

  const impactedKeys = new Set([
    rootKey,
    ...blockers.map(item => item.key),
    ...dependents.map(item => item.key)
  ]);

  const footprint = analyzeFootprint({
    rootKey,
    context,
    impactedKeys,
    evidence,
    paths
  });

  findings.push(...footprint.findings);

  if (codeContext && Array.isArray(codeContext.evidence)) {
    for (const record of codeContext.evidence) {
      evidence.addCodeEvidence(record);
    }
  }

  if (codeImpact) {
    if (codeImpact.limitations.length > 0) {
      for (const item of codeImpact.limitations) {
        limitations.push({
          id: `m1:limitation:${String(item.code).toLowerCase().replaceAll('_', '-')}`,
          source: 'M1',
          code: item.code,
          message: item.message,
          affects: item.affects || ['codeImpact']
        });
      }
    }

    if (codeImpact.changedFiles.length > 0) {
      findings.push({
        id: 'm1:code-impact:changed-files',
        category: 'code-impact',
        classification: 'explicit',
        severity: 'informational',
        title: `${codeImpact.changedFiles.length} changed code file(s), ${codeImpact.changedSymbols.length} modified symbol(s)`,
        description: 'Actual source changes observed in authorized Bitbucket evidence: ' +
          codeImpact.changedFiles.slice(0, 6).map(file => `${file.path} (${file.changeType})`).join('; ') + '.',
        entityIds: codeImpact.graphNodeIds,
        pathId: null,
        evidenceRefs: codeImpact.evidenceIds
      });
    }
  }


  // ------------------------------------------------------------------
  // 5. Stakeholders of impacted work (never used as dependencies)
  // ------------------------------------------------------------------

  const stakeholders = collectStakeholders(
    impactedKeys,
    rootKey,
    jira,
    issueInfo
  );


  // ------------------------------------------------------------------
  // 6. Limitations
  // ------------------------------------------------------------------

  limitations.push(
    ...collectLimitations({
      snapshot,
      traversal,
      operational,
      services
    })
  );


  // ------------------------------------------------------------------
  // 7. Graph overlay against stable M0 identifiers
  // ------------------------------------------------------------------

  const overlay = buildGraphOverlay({
    graph: snapshot.graph,
    rootKey,
    paths,
    findings,
    blockers,
    dependents,
    services,
    footprint
  });

  if (overlay.missingNodeIds.length > 0) {
    limitations.push({
      id: 'm1:limitation:graph-reference-missing',
      source: 'graph',
      code: 'GRAPH_REFERENCE_MISSING',
      message:
        `${overlay.missingNodeIds.length} impacted entit` +
        `${overlay.missingNodeIds.length === 1 ? 'y is' : 'ies are'} ` +
        'not present in the context graph and cannot be highlighted.',
      affects: ['graph-overlay'],
      references: overlay.missingNodeIds
    });
  }


  // ------------------------------------------------------------------
  // 8. Result
  // ------------------------------------------------------------------

  findings.sort((a, b) =>
    severitySortKey(b.severity) - severitySortKey(a.severity) ||
    a.id.localeCompare(b.id)
  );

  const impactSeverity = overallSeverity(
    findings,
    limitations.length > 0
  );

  const countStates = items => ({
    total: items.length,
    unresolved: items.filter(
      item => item.state === WORK_STATE.UNRESOLVED
    ).length,
    unknown: items.filter(
      item => item.state === WORK_STATE.UNKNOWN
    ).length,
    resolved: items.filter(
      item => item.state === WORK_STATE.RESOLVED
    ).length
  });

  const summary = {
    rootIssueKey: rootKey,

    impactSeverity,

    unknownFactors: findings.filter(
      finding => finding.severity === 'unknown'
    ).length,

    coverage: limitations.length > 0 ? 'partial' : 'complete',

    blockers: {
      direct: countStates(blockers.filter(item => item.direct)),
      transitive: countStates(blockers.filter(item => !item.direct))
    },

    dependents: {
      direct: countStates(dependents.filter(item => item.direct)),
      transitive: countStates(dependents.filter(item => !item.direct))
    },

    services: {
      inferred: services.filter(
        service => service.classification === 'inferred'
      ).length,
      potential: services.filter(
        service => service.classification === 'potential'
      ).length,
      critical: services.filter(service => service.tier === 1).length,
      unknownTier: services.filter(service => service.tier === null).length
    },

    footprint: {
      pullRequests: footprint.pullRequests.length,
      repositories: footprint.repositories.length,
      documents: footprint.documents.length,
      components: footprint.components.length,
      releases: footprint.releases.length,
      unreleasedReleases: footprint.releases.filter(
        release => release.released !== true
      ).length,
      ...(codeImpact ? {
        changedCodeFiles: codeImpact.changedFiles.length,
        changedSymbols: codeImpact.changedSymbols.length,
        codeFindings: codeContext?.findings?.length || 0
      } : {})
    },

    stakeholders: stakeholders.length,

    limitations: limitations.length
  };

  return createModuleResult({
    module: 'M1',
    snapshotId,

    status: limitations.length > 0
      ? MODULE_STATUS.PARTIAL
      : MODULE_STATUS.COMPLETED,

    summary,
    findings,

    graphOverlay: {
      highlightedNodeIds: overlay.highlightedNodeIds,
      highlightedEdgeIds: overlay.highlightedEdgeIds,
      annotations: overlay.annotations,
      rootNodeId: overlay.rootNodeId,
      paths: overlay.paths
    },

    evidence: evidence.list(),
    limitations,

    data: {
      blockers: blockers.map(stripInternal),
      dependents: dependents.map(stripInternal),
      services: services.map(stripServiceInternal),
      footprint: {
        pullRequests: footprint.pullRequests,
        repositories: footprint.repositories,
        documents: footprint.documents,
        components: footprint.components,
        releases: footprint.releases
      },
      ...(codeImpact ? { codeImpact } : {}),
      stakeholders
    },

    metadata: {
      analysisVersion: BLAST_RADIUS_ANALYSIS_VERSION,
      ruleSet: BLAST_RADIUS_RULE_SET,
      rootIssueKey: rootKey,
      snapshotGeneratedAt: snapshot.generatedAt ?? null,
      ...metadata
    }
  });
}


// ====================================================================
// Work items and links
// ====================================================================

/**
 * Builds a key -> work item map from the root issue, the multi-hop
 * traversal and the root's direct links (which survive even when the
 * traversal failed or hit its limits).
 */
function collectIssues(jira, traversal) {
  const issues = new Map();
  const rootKey = jira.issue.key;

  issues.set(rootKey, {
    ...jira.issue,
    assignee: jira.people?.assignee ?? null,
    depth: 0,
    path: [rootKey],
    collectionStatus: 'collected'
  });

  for (const issue of traversal?.issues || []) {
    if (!issue?.key || issue.key === rootKey) continue;

    issues.set(issue.key, issue);
  }

  // Direct link targets carry only a reference (no status category), so
  // their state remains "unknown" unless the traversal collected them.
  for (const link of jira.relationships?.linkedIssues || []) {
    const key = link.target?.key;

    if (!key || issues.has(key)) continue;

    issues.set(key, {
      ...link.target,
      depth: 1,
      path: [rootKey, key],
      collectionStatus: 'reference-only'
    });
  }

  return issues;
}


/**
 * Collects explicit Jira links from the root issue and the traversal,
 * deduplicated by Jira link ID.
 */
function collectLinks(rootKey, jira, traversal) {
  const links = new Map();

  function add(link) {
    if (!link.sourceKey || !link.targetKey) return;

    const id = link.linkId != null
      ? `jira-link:${link.linkId}`
      : JSON.stringify([
          link.sourceKey,
          link.targetKey,
          link.relationship ?? null
        ]);

    if (!links.has(id)) {
      links.set(id, { ...link, id });
    }
  }

  for (const link of jira.relationships?.linkedIssues || []) {
    add({
      linkId: link.id ?? null,
      sourceKey: rootKey,
      targetKey: link.target?.key,
      type: link.type ?? null,
      relationship: link.relationship ?? null,
      direction: link.direction ?? null
    });
  }

  for (const link of traversal?.relationships || []) {
    add({
      linkId: link.linkId ?? null,
      sourceKey: link.sourceKey,
      targetKey: link.targetKey,
      type: link.type ?? null,
      relationship: link.relationship ?? null,
      direction: link.direction ?? null
    });
  }

  return Array.from(links.values());
}


/**
 * Breadth-first walk over dependencies starting at the root, so each
 * item is reported with its shortest path. Cycles are handled by the
 * visited set.
 *
 * @param {string} rootKey
 * @param {Array} dependencies
 * @param {Function} fromKey Key the walk is currently at.
 * @param {Function} toKey   Key reached by following the dependency.
 */
function walkDependencies(rootKey, dependencies, fromKey, toKey) {
  const outgoing = new Map();

  for (const dependency of dependencies) {
    const from = fromKey(dependency);

    if (!outgoing.has(from)) outgoing.set(from, []);

    outgoing.get(from).push(dependency);
  }

  const visited = new Set([rootKey]);
  const results = [];

  const queue = [{
    key: rootKey,
    pathKeys: [rootKey],
    links: []
  }];

  while (queue.length > 0) {
    const current = queue.shift();

    for (const dependency of outgoing.get(current.key) || []) {
      const next = toKey(dependency);

      if (visited.has(next)) continue;

      visited.add(next);

      const entry = {
        key: next,
        hops: current.pathKeys.length,
        pathKeys: [...current.pathKeys, next],
        links: [...current.links, dependency.link],
        kind: dependency.kind
      };

      results.push(entry);
      queue.push(entry);
    }
  }

  return results;
}


function describeWorkItem(issue, entry) {
  return {
    key: entry.key,
    nodeId: nodeId.issue(entry.key),
    summary: issue.summary ?? null,
    status: issue.status ?? null,
    statusCategory: issue.statusCategory ?? null,
    issueType: issue.issueType ?? null,
    priority: issue.priority ?? null,
    collectionStatus: issue.collectionStatus ?? null,
    kind: entry.kind,
    hops: entry.hops,
    direct: entry.hops === 1,
    path: entry.pathKeys,
    links: entry.links
  };
}


function stripInternal(item) {
  const { links, ...rest } = item;

  return {
    ...rest,
    linkIds: links.map(link => link.linkId ?? link.id)
  };
}


function withSummary(key, summary) {
  return summary ? `${key} — ${summary}` : key;
}


function formatPath(pathKeys) {
  return pathKeys.join(' → ');
}


function describePrerequisite(blocker, rootKey) {
  const relation =
    blocker.kind === DEPENDENCY_KIND.DEPENDS_ON
      ? 'depends on'
      : 'is blocked by';

  const route = blocker.direct
    ? `${rootKey} ${relation} ${blocker.key}.`
    : `${rootKey} is transitively gated by ${blocker.key} ` +
      `(path: ${formatPath(blocker.path)}, each item waiting on the next).`;

  if (blocker.state === WORK_STATE.UNKNOWN) {
    return `${route} The status of ${blocker.key} could not be verified; ` +
      'treat it as unresolved until confirmed.';
  }

  const status = blocker.status ? ` (${blocker.status})` : '';

  const chain = blocker.chainResolved
    ? ' A work item on this path is already resolved, so this item may ' +
      'no longer gate the change, but it remains unfinished upstream work.'
    : '';

  return `${route} ${blocker.key} is unresolved${status}.${chain}`;
}


function describeDependent(dependent, rootKey) {
  const route = dependent.direct
    ? `${dependent.key} waits on ${rootKey}.`
    : `${dependent.key} waits on ${rootKey} transitively ` +
      `(path: ${formatPath(dependent.path)}).`;

  if (dependent.state === WORK_STATE.UNKNOWN) {
    return `${route} Its status could not be verified. Changes to or ` +
      `delays in ${rootKey} may affect it.`;
  }

  return `${route} Changes to or delays in ${rootKey} affect this ` +
    'unresolved work.';
}


function addDependencyPath(paths, { id, kind, pathKeys, links }) {
  const pathId = `path:${id}`;

  paths.push({
    id: pathId,
    kind,
    nodeIds: pathKeys.map(nodeId.issue),
    hops: links.map((link, index) => ({
      from: nodeId.issue(pathKeys[index]),
      to: nodeId.issue(pathKeys[index + 1]),
      types: HOP_TYPES.ISSUE_TO_ISSUE,
      linkId: link.linkId ?? null
    }))
  });

  return pathId;
}


// ====================================================================
// Services
// ====================================================================

function analyzeServices({
  rootKey,
  operational,
  issueInfo,
  evidence,
  paths
}) {
  const serviceList = operational?.services || [];

  if (serviceList.length === 0) return [];

  const servicesById = new Map(
    serviceList.map(service => [service.id, service])
  );

  const incidentsByKey = new Map(
    (operational.incidents || []).map(incident => [incident.key, incident])
  );

  const results = new Map();

  // Path of issue keys from the root to an incident.
  function incidentPath(incident) {
    const relationship = incident.discovery?.relationship;

    if (relationship === 'TRAVERSED_INCIDENT') {
      const known = issueInfo(incident.key).path;

      if (Array.isArray(known) && known.length > 0) return known;
    }

    if (relationship === 'EXPLICIT_INCIDENT_LINK') {
      const anchors = (incident.linkedIssues || [])
        .map(key => issueInfo(key))
        .filter(issue => Array.isArray(issue.path))
        .sort((a, b) =>
          (a.depth ?? 0) - (b.depth ?? 0) ||
          String(a.key).localeCompare(String(b.key))
        );

      if (anchors.length > 0) {
        return [...anchors[0].path, incident.key];
      }
    }

    return [rootKey, incident.key];
  }

  // Directly associated services (through incidents).
  for (const service of serviceList) {
    const incidents = (service.affectedIncidentKeys || [])
      .map(key => incidentsByKey.get(key))
      .filter(Boolean);

    if (incidents.length === 0) continue;

    const inferredIncidents = incidents.filter(incident =>
      INFERRED_INCIDENT_RELATIONSHIPS.has(
        incident.discovery?.relationship
      )
    );

    const classification = inferredIncidents.length > 0
      ? 'inferred'
      : 'potential';

    const primary = [...(inferredIncidents.length
      ? inferredIncidents
      : incidents)]
      .sort((a, b) => String(a.key).localeCompare(String(b.key)))[0];

    const issuePath = incidentPath(primary);

    const pathNodeIds = [
      ...issuePath.map(nodeId.issue),
      nodeId.service(service.id)
    ];

    const pathId = `path:service:${service.id}`;

    paths.push({
      id: pathId,
      kind: 'service',
      nodeIds: pathNodeIds,
      hops: pathNodeIds.slice(0, -1).map((from, index) => {
        const to = pathNodeIds[index + 1];

        const isLastIssueHop = index === issuePath.length - 2;

        return {
          from,
          to,
          types:
            index === pathNodeIds.length - 2
              ? HOP_TYPES.INCIDENT_TO_SERVICE
              : isLastIssueHop
                ? HOP_TYPES.ISSUE_TO_INCIDENT
                : HOP_TYPES.ISSUE_TO_ISSUE,
          linkId: null
        };
      })
    });

    const tier = parseServiceTier(service);

    results.set(service.id, {
      id: service.id,
      nodeId: nodeId.service(service.id),
      name: service.name || null,
      tier,
      metadataStatus: service.metadataStatus ?? null,
      classification,
      incidentKeys: incidents.map(incident => incident.key),
      propagatedFrom: null,
      severity: serviceSeverity({ tier, classification }),
      pathId,
      pathNodeIds,
      evidenceRefs: [
        ...incidents.map(incident => evidence.addIncident(incident)),
        evidence.addService(service)
      ]
    });
  }

  // Propagation: if A DEPENDS_ON B and B is in the blast radius, A may be
  // impacted. Breadth-first so each service keeps its shortest path.
  const dependencies =
    operational.serviceDependencies?.relationships || [];

  const dependentsOf = new Map();

  for (const dependency of dependencies) {
    if (!dependentsOf.has(dependency.targetServiceId)) {
      dependentsOf.set(dependency.targetServiceId, []);
    }

    dependentsOf.get(dependency.targetServiceId).push(dependency);
  }

  const queue = Array.from(results.values());

  while (queue.length > 0) {
    const current = queue.shift();

    for (const dependency of dependentsOf.get(current.id) || []) {
      const dependentId = dependency.sourceServiceId;

      if (!dependentId || results.has(dependentId)) continue;

      const service = servicesById.get(dependentId) || {
        id: dependentId,
        name: dependency.sourceName ?? null,
        metadataStatus: 'unavailable'
      };

      const tier = parseServiceTier(service);

      const pathNodeIds = [
        ...current.pathNodeIds,
        nodeId.service(dependentId)
      ];

      const pathId = `path:service:${dependentId}`;

      const parentPath = paths.find(path => path.id === current.pathId);

      paths.push({
        id: pathId,
        kind: 'dependent-service',
        nodeIds: pathNodeIds,
        hops: [
          ...(parentPath?.hops || []),
          {
            from: current.nodeId,
            to: nodeId.service(dependentId),
            types: HOP_TYPES.SERVICE_TO_SERVICE,
            linkId: null
          }
        ]
      });

      const entry = {
        id: dependentId,
        nodeId: nodeId.service(dependentId),
        name: service.name || dependency.sourceName || null,
        tier,
        metadataStatus: service.metadataStatus ?? null,
        classification: 'potential',
        incidentKeys: [],
        propagatedFrom: {
          id: current.id,
          name: current.name
        },
        severity: serviceSeverity({ tier, classification: 'potential' }),
        pathId,
        pathNodeIds,
        evidenceRefs: [
          evidence.addServiceDependency(dependency),
          evidence.addService(service)
        ]
      };

      results.set(dependentId, entry);
      queue.push(entry);
    }
  }

  return Array.from(results.values());
}


function serviceLabel(service) {
  return service.name || `Service ${String(service.id).split('/').pop()}`;
}


function describeServiceTitle(service) {
  if (service.propagatedFrom) {
    return `Potentially impacted dependent service: ${serviceLabel(service)}`;
  }

  return service.classification === 'inferred'
    ? `Service in blast radius: ${serviceLabel(service)}`
    : `Potentially affected service: ${serviceLabel(service)}`;
}


function describeService(service) {
  const tier = service.tier === null
    ? 'Service tier unavailable, so criticality could not be assessed.'
    : `Tier ${service.tier}${service.tier === 1 ? ' (critical)' : ''}.`;

  if (service.propagatedFrom) {
    return `${serviceLabel(service)} depends on ` +
      `${service.propagatedFrom.name || service.propagatedFrom.id}, ` +
      'which is in the blast radius (Assets dependency). ' + tier;
  }

  if (service.classification === 'inferred') {
    return 'Inferred from operational incident(s) ' +
      `${service.incidentKeys.join(', ')} connected to this change. ` + tier;
  }

  return 'Incident(s) ' +
    `${service.incidentKeys.join(', ')} match this change by label only; ` +
    'the association is not confirmed. ' + tier;
}


function stripServiceInternal(service) {
  const { evidenceRefs, pathNodeIds, ...rest } = service;

  return rest;
}


// ====================================================================
// Footprint
// ====================================================================

function analyzeFootprint({
  rootKey,
  context,
  impactedKeys,
  evidence,
  paths
}) {
  const jira = context.jira;
  const rootNodeId = nodeId.issue(rootKey);
  const findings = [];

  // Pull requests linked to any impacted work item.
  const pullRequests = (context.developmentContext?.pullRequests || [])
    .filter(pr =>
      (pr.linkedIssues || []).some(key => impactedKeys.has(key))
    )
    .map(pr => ({
      id: pr.id,
      nodeId: nodeId.pullRequest(pr.id),
      title: pr.title ?? null,
      displayId: pr.displayId ?? null,
      status: pr.status ?? null,
      repositoryId: pr.repositoryId ?? null,
      linkedIssues: (pr.linkedIssues || []).filter(key =>
        impactedKeys.has(key)
      ),
      evidenceRef: evidence.addPullRequest(pr)
    }));

  const repositoryIds = [...new Set(
    pullRequests.map(pr => pr.repositoryId).filter(Boolean)
  )];

  const repositories = repositoryIds.map(id => ({
    id,
    nodeId: nodeId.repository(id),
    pullRequestIds: pullRequests
      .filter(pr => pr.repositoryId === id)
      .map(pr => pr.id)
  }));

  for (const pr of pullRequests) {
    paths.push({
      id: `path:pull-request:${pr.id}`,
      kind: 'footprint',
      nodeIds: [
        ...pr.linkedIssues.map(nodeId.issue),
        pr.nodeId,
        ...(pr.repositoryId ? [nodeId.repository(pr.repositoryId)] : [])
      ],
      hops: [
        ...pr.linkedIssues.map(key => ({
          from: nodeId.issue(key),
          to: pr.nodeId,
          types: HOP_TYPES.ISSUE_TO_PULL_REQUEST,
          linkId: null
        })),
        ...(pr.repositoryId
          ? [{
              from: pr.nodeId,
              to: nodeId.repository(pr.repositoryId),
              types: HOP_TYPES.PULL_REQUEST_TO_REPOSITORY,
              linkId: null
            }]
          : [])
      ]
    });
  }

  if (pullRequests.length > 0) {
    findings.push({
      id: 'm1:footprint:code',
      category: 'code-footprint',
      classification: 'explicit',
      severity: 'informational',
      title:
        `${pullRequests.length} pull request(s) across ` +
        `${repositories.length} repositor` +
        `${repositories.length === 1 ? 'y' : 'ies'} linked to impacted work`,
      description:
        'Code changes linked to the change or its dependent work items: ' +
        pullRequests
          .map(pr => `${pr.title || pr.displayId || pr.id}` +
            `${pr.status ? ` (${pr.status})` : ''}`)
          .join('; ') + '.',
      entityIds: [
        ...pullRequests.map(pr => pr.nodeId),
        ...repositories.map(repository => repository.nodeId)
      ],
      pathId: null,
      evidenceRefs: pullRequests.map(pr => pr.evidenceRef)
    });
  }

  // Documents that explicitly mention the change.
  const documents = (context.confluence?.documents || [])
    .filter(document => document.explicitIssueMention === true)
    .map(document => ({
      id: document.id,
      nodeId: nodeId.document(document.id),
      title: document.title ?? null,
      webUrl: document.webUrl ?? null,
      evidenceRef: evidence.addDocument(document)
    }));

  for (const document of documents) {
    paths.push({
      id: `path:document:${document.id}`,
      kind: 'footprint',
      nodeIds: [rootNodeId, document.nodeId],
      hops: [{
        from: rootNodeId,
        to: document.nodeId,
        types: HOP_TYPES.ISSUE_TO_DOCUMENT,
        linkId: null
      }]
    });
  }

  if (documents.length > 0) {
    findings.push({
      id: 'm1:footprint:documentation',
      category: 'documentation',
      classification: 'explicit',
      severity: 'informational',
      title:
        `${documents.length} document(s) reference ${rootKey} — ` +
        'review for required updates',
      description:
        'Confluence pages that explicitly mention the change: ' +
        documents.map(document => document.title || document.id).join('; ') +
        '.',
      entityIds: documents.map(document => document.nodeId),
      pathId: null,
      evidenceRefs: documents.map(document => document.evidenceRef)
    });
  }

  // Components and target releases of the change itself.
  const components = (jira.components || []).map(component => ({
    id: component.id,
    nodeId: nodeId.component(component.id),
    name: component.name ?? null
  }));

  const releases = (jira.releases?.fixVersions || []).map(release => ({
    id: release.id,
    nodeId: nodeId.release(release.id),
    name: release.name ?? null,
    released: release.released ?? null,
    releaseDate: release.releaseDate ?? null
  }));

  for (const component of components) {
    paths.push({
      id: `path:component:${component.id}`,
      kind: 'footprint',
      nodeIds: [rootNodeId, component.nodeId],
      hops: [{
        from: rootNodeId,
        to: component.nodeId,
        types: HOP_TYPES.ISSUE_TO_COMPONENT,
        linkId: null
      }]
    });
  }

  for (const release of releases) {
    paths.push({
      id: `path:release:${release.id}`,
      kind: 'footprint',
      nodeIds: [rootNodeId, release.nodeId],
      hops: [{
        from: rootNodeId,
        to: release.nodeId,
        types: HOP_TYPES.ISSUE_TO_RELEASE,
        linkId: null
      }]
    });
  }

  if (components.length > 0) {
    findings.push({
      id: 'm1:footprint:components',
      category: 'component',
      classification: 'explicit',
      severity: 'informational',
      title:
        `Change touches ${components.length} component(s): ` +
        components.map(component => component.name || component.id)
          .join(', '),
      description:
        `Components recorded on ${rootKey} in Jira.`,
      entityIds: components.map(component => component.nodeId),
      pathId: null,
      evidenceRefs: [evidence.addIssueField(rootKey, 'components')]
    });
  }

  const unreleased = releases.filter(release => release.released !== true);

  if (unreleased.length > 0) {
    findings.push({
      id: 'm1:footprint:release',
      category: 'release',
      classification: 'explicit',
      severity: 'informational',
      title:
        'Targets unreleased version(s): ' +
        unreleased.map(release => release.name || release.id).join(', '),
      description:
        `Fix versions recorded on ${rootKey} that have not been released.`,
      entityIds: unreleased.map(release => release.nodeId),
      pathId: null,
      evidenceRefs: [evidence.addIssueField(rootKey, 'fixVersions')]
    });
  }

  return {
    findings,
    pullRequests: pullRequests.map(({ evidenceRef, ...rest }) => rest),
    repositories,
    documents: documents.map(({ evidenceRef, ...rest }) => rest),
    components,
    releases
  };
}


// ====================================================================
// Stakeholders
// ====================================================================

function collectStakeholders(impactedKeys, rootKey, jira, issueInfo) {
  const people = new Map();

  for (const key of impactedKeys) {
    const assignee = key === rootKey
      ? jira.people?.assignee
      : issueInfo(key).assignee;

    if (!assignee?.accountId) continue;

    const existing = people.get(assignee.accountId);

    people.set(assignee.accountId, {
      accountId: assignee.accountId,
      displayName: assignee.displayName ?? null,
      issueKeys: [...(existing?.issueKeys || []), key]
    });
  }

  return Array.from(people.values())
    .sort((a, b) => a.accountId.localeCompare(b.accountId));
}


// ====================================================================
// Limitations
// ====================================================================

function collectLimitations({
  snapshot,
  traversal,
  operational,
  services
}) {
  const limitations = [];
  const sources = snapshot.sources || {};

  const add = (code, source, message, affects, references) => {
    limitations.push({
      id: `m1:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
      source,
      code,
      message,
      affects,
      ...(references ? { references } : {})
    });
  };

  if (snapshot.validation?.status === 'invalid') {
    add(
      'SNAPSHOT_VALIDATION_FAILED',
      'contextValidation',
      'The context snapshot failed integrity validation; results may be inaccurate.',
      ['all']
    );
  }

  if (!traversal) {
    add(
      'DEPENDENCY_TRAVERSAL_UNAVAILABLE',
      'dependencyTraversal',
      'Multi-hop dependency data is unavailable. Only direct links were ' +
        'analysed and their status could not be verified.',
      ['blockers', 'dependents']
    );
  } else {
    if (traversal.statistics?.truncated) {
      const config = traversal.configuration || {};

      add(
        'TRAVERSAL_LIMIT_REACHED',
        'dependencyTraversal',
        'Dependency traversal stopped at its configured limits ' +
          `(depth ${config.maxDepth ?? '?'}, ${config.maxIssues ?? '?'} issues). ` +
          'Additional transitive blockers or dependents may exist.',
        ['blockers', 'dependents']
      );
    }

    const failed = (traversal.issues || [])
      .filter(issue => issue.collectionStatus === 'failed')
      .map(issue => issue.key);

    if (failed.length > 0) {
      add(
        'ISSUE_DETAILS_UNAVAILABLE',
        'dependencyTraversal',
        `Details could not be retrieved for ${failed.join(', ')}; their ` +
          'status and onward dependencies are unknown.',
        ['blockers', 'dependents'],
        failed
      );
    }

    const linksMissing = (traversal.issues || [])
      .filter(issue =>
        issue.collectionStatus === 'collected' &&
        issue.linksAvailable === false
      )
      .map(issue => issue.key);

    if (linksMissing.length > 0) {
      add(
        'ISSUE_LINKS_UNAVAILABLE',
        'dependencyTraversal',
        `Links could not be read for ${linksMissing.join(', ')}; onward ` +
          'dependencies are unknown.',
        ['blockers', 'dependents'],
        linksMissing
      );
    }
  }

  if (!operational) {
    add(
      'SERVICE_CONTEXT_UNAVAILABLE',
      'jiraServiceManagement',
      'Operational incident and service context is unavailable; affected ' +
        'services could not be assessed.',
      ['services']
    );
  } else {
    if (operational.status !== 'collected') {
      add(
        'SERVICE_CONTEXT_PARTIAL',
        'jiraServiceManagement',
        'Operational incident and service context is incomplete.',
        ['services']
      );
    }

    if (operational.coverage?.affectedServicesFieldAvailable === false) {
      add(
        'AFFECTED_SERVICES_FIELD_UNAVAILABLE',
        'jiraServiceManagement',
        'The incident "Affected services" field is unavailable, so ' +
          'services cannot be linked to incidents.',
        ['services']
      );
    }

    const dependencyStatus = operational.serviceDependencies?.status;

    if (services.length > 0 && dependencyStatus !== 'collected') {
      add(
        'SERVICE_DEPENDENCIES_INCOMPLETE',
        'assets',
        'Service dependency data from Assets is incomplete; dependent ' +
          'services may be missing.',
        ['services']
      );
    }

    const unknownTier = services
      .filter(service => service.tier === null)
      .map(service => service.id);

    if (unknownTier.length > 0) {
      add(
        'SERVICE_TIER_UNAVAILABLE',
        'jiraServiceManagement',
        `Tier is unavailable for ${unknownTier.length} service(s); their ` +
          'criticality is unknown.',
        ['services'],
        unknownTier
      );
    }
  }

  const developmentStatus = sources.developmentContext?.status;

  if (developmentStatus !== 'collected') {
    add(
      'DEVELOPMENT_CONTEXT_INCOMPLETE',
      'developmentContext',
      'Pull request and repository context is ' +
        `${developmentStatus || 'unavailable'}; the code footprint may be incomplete.`,
      ['footprint']
    );
  }

  const confluenceStatus = sources.confluence?.status;

  if (confluenceStatus !== 'collected') {
    add(
      'DOCUMENTATION_CONTEXT_INCOMPLETE',
      'confluence',
      'Documentation context is ' +
        `${confluenceStatus || 'unavailable'}; documents referencing the ` +
        'change may be missing.',
      ['footprint']
    );
  }

  return limitations;
}


// ====================================================================
// Graph overlay
// ====================================================================

function buildGraphOverlay({
  graph,
  rootKey,
  paths,
  findings,
  blockers,
  dependents,
  services,
  footprint
}) {
  const graphNodes = new Set(
    (graph?.nodes || []).map(node => node.id)
  );

  const graphEdges = graph?.edges || [];

  const rootNodeId = graph?.rootId || nodeId.issue(rootKey);

  const connects = (edge, a, b) =>
    (edge.source === a && edge.target === b) ||
    (edge.source === b && edge.target === a);

  function resolveHop(hop) {
    return graphEdges
      .filter(edge => {
        if (!connects(edge, hop.from, hop.to)) return false;

        if (!hop.types.includes(edge.type)) return false;

        if (hop.linkId == null) return true;

        // Dependency hops are matched to the exact Jira link.
        return (edge.evidence || []).some(item =>
          item.source === 'jira' &&
          String(item.reference) === String(hop.linkId)
        );
      })
      .map(edge => edge.id);
  }

  const highlightedNodes = new Set();
  const highlightedEdges = new Set();
  const missingNodes = new Set();

  const resolvedPaths = paths.map(path => {
    const edgeIds = [];
    let complete = true;

    for (const id of path.nodeIds) {
      if (graphNodes.has(id)) {
        highlightedNodes.add(id);
      } else {
        missingNodes.add(id);
        complete = false;
      }
    }

    for (const hop of path.hops) {
      const ids = resolveHop(hop);

      if (ids.length === 0) complete = false;

      for (const id of ids) {
        edgeIds.push(id);
        highlightedEdges.add(id);
      }
    }

    return {
      id: path.id,
      kind: path.kind,
      nodeIds: path.nodeIds.filter(id => graphNodes.has(id)),
      edgeIds: [...new Set(edgeIds)],
      complete
    };
  });

  if (graphNodes.has(rootNodeId)) {
    highlightedNodes.add(rootNodeId);
  }

  // One annotation per node, combining all of its roles.
  const annotations = new Map();

  function annotate(id, role, severity, label) {
    if (!graphNodes.has(id)) return;

    const existing = annotations.get(id);

    if (!existing) {
      annotations.set(id, {
        nodeId: id,
        roles: [role],
        severity: severity ?? null,
        label
      });

      return;
    }

    if (!existing.roles.includes(role)) existing.roles.push(role);

    if (
      severity &&
      severitySortKey(severity) > severitySortKey(existing.severity)
    ) {
      existing.severity = severity;
      existing.label = label;
    }
  }

  annotate(rootNodeId, 'change', null, 'Change under analysis');

  for (const blocker of blockers) {
    annotate(
      blocker.nodeId,
      blocker.direct ? 'direct-blocker' : 'transitive-blocker',
      blocker.severity || 'informational',
      blocker.state === WORK_STATE.RESOLVED
        ? 'Resolved blocker'
        : blocker.direct ? 'Direct blocker' : 'Transitive blocker'
    );
  }

  for (const dependent of dependents) {
    annotate(
      dependent.nodeId,
      dependent.direct ? 'direct-dependent' : 'transitive-dependent',
      dependent.severity || 'informational',
      dependent.state === WORK_STATE.RESOLVED
        ? 'Resolved dependent'
        : dependent.direct ? 'Dependent work' : 'Transitive dependent'
    );
  }

  for (const service of services) {
    annotate(
      service.nodeId,
      service.propagatedFrom
        ? 'dependent-service'
        : service.classification === 'inferred'
          ? 'affected-service'
          : 'potentially-affected-service',
      service.severity,
      service.propagatedFrom
        ? 'Dependent service (potential)'
        : service.classification === 'inferred'
          ? 'Affected service (inferred)'
          : 'Affected service (potential)'
    );
  }

  for (const pr of footprint.pullRequests) {
    annotate(pr.nodeId, 'pull-request', 'informational', 'Linked code change');
  }

  for (const repository of footprint.repositories) {
    annotate(repository.nodeId, 'repository', 'informational', 'Repository');
  }

  for (const document of footprint.documents) {
    annotate(document.nodeId, 'documentation', 'informational', 'Documentation');
  }

  for (const component of footprint.components) {
    annotate(component.nodeId, 'component', 'informational', 'Component');
  }

  for (const release of footprint.releases) {
    annotate(release.nodeId, 'release', 'informational', 'Target release');
  }

  // Intermediate entities (e.g. incidents linking a service) that are
  // highlighted but have no role of their own.
  for (const id of highlightedNodes) {
    if (!annotations.has(id)) {
      annotate(id, 'path', null, 'On impact path');
    }
  }

  // Keep finding entity references consistent with the overlay.
  for (const finding of findings) {
    finding.entityIds = finding.entityIds.filter(id => graphNodes.has(id));
  }

  return {
    rootNodeId,
    highlightedNodeIds: Array.from(highlightedNodes),
    highlightedEdgeIds: Array.from(highlightedEdges),
    annotations: Array.from(annotations.values()),
    paths: resolvedPaths,
    missingNodeIds: Array.from(missingNodes)
  };
}


// ====================================================================
// Evidence registry
// ====================================================================

/**
 * Collects deduplicated evidence records. Each add* method returns the
 * evidence ID to reference from findings.
 */
function createEvidenceRegistry() {
  const records = new Map();

  function add(record) {
    if (!records.has(record.id)) {
      records.set(record.id, record);
    }

    return record.id;
  }

  return {
    addJiraLink(link) {
      return add({
        id: link.linkId != null
          ? `evidence:jira-link:${link.linkId}`
          : `evidence:jira-link:${link.id}`,
        source: 'jira',
        kind: 'issue-link',
        reference: link.linkId ?? null,
        description:
          `${link.sourceKey} ${link.relationship || link.type || 'linked to'} ` +
          `${link.targetKey}`
      });
    },

    addIssueStatus(issue) {
      return add({
        id: `evidence:jira-issue:${issue.key}`,
        source: 'jira',
        kind: 'issue-status',
        reference: issue.key,
        description:
          issue.collectionStatus === 'failed'
            ? `${issue.key}: details could not be retrieved`
            : `${issue.key} status: ${issue.status || 'unknown'} ` +
              `(category: ${issue.statusCategory || 'unknown'})`
      });
    },

    addIssueField(issueKey, field) {
      return add({
        id: `evidence:jira-field:${issueKey}:${field}`,
        source: 'jira',
        kind: 'issue-field',
        reference: issueKey,
        description: `${issueKey} field "${field}"`
      });
    },

    addIncident(incident) {
      return add({
        id: `evidence:jsm-incident:${incident.key}`,
        source: 'jiraServiceManagement',
        kind: 'incident',
        reference: incident.key,
        description:
          `${incident.key}: ${incident.summary || 'Incident'} ` +
          `(${incident.discovery?.relationship || 'unknown relationship'})`
      });
    },

    addService(service) {
      return add({
        id: `evidence:service:${service.id}`,
        source: 'jiraServiceManagement',
        kind: 'service',
        reference: service.id,
        description:
          `${service.name || service.id} ` +
          `(metadata: ${service.metadataStatus || 'unknown'})`
      });
    },

    addServiceDependency(dependency) {
      return add({
        id: `evidence:assets-dependency:${dependency.id}`,
        source: 'assets',
        kind: 'service-dependency',
        reference: dependency.evidence ?? null,
        description:
          `${dependency.sourceName || dependency.sourceServiceId} depends on ` +
          `${dependency.targetName || dependency.targetServiceId}`
      });
    },

    addPullRequest(pr) {
      return add({
        id: `evidence:pull-request:${pr.id}`,
        source: 'teamworkGraph',
        kind: 'pull-request',
        reference: pr.id,
        description:
          `${pr.title || pr.displayId || pr.id} linked to ` +
          `${(pr.linkedIssues || []).join(', ')}`
      });
    },

    addCodeEvidence(record) {
      if (!record?.id) return null;
      return add({
        id: record.id,
        source: 'bitbucket',
        kind: record.kind || 'code-evidence',
        reference: record.reference || null,
        description: record.description || 'Bitbucket code evidence'
      });
    },

    addDocument(document) {
      return add({
        id: `evidence:confluence-document:${document.id}`,
        source: 'confluence',
        kind: 'document',
        reference: document.id,
        description:
          `"${document.title || document.id}" explicitly mentions the change`
      });
    },

    list() {
      return Array.from(records.values());
    }
  };
}
