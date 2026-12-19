
import { buildCodeGraphEntities } from '../../code-intelligence/services/graph-overlay.service.js';


export function buildContextGraph(snapshot) {
  const nodes = new Map();
  const edges = new Map();

  // Edges between each unordered pair of nodes, so "is there already a
  // relationship between A and B?" is a lookup instead of a scan of every
  // edge.
  const edgesByPair = new Map();

  const pairKey = (a, b) =>
    a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;

  const jira = snapshot.context.jira;
  const graph = snapshot.context.teamworkGraph;
  

  function addNode(id, type, label, data = {}, source = 'jira') {
    if (!id) return null;

    const existing = nodes.get(id);

    nodes.set(id, {
      id,
      type,
      label: existing?.label || label,
      data: {
        ...data,
        ...existing?.data
      },
      sources: [
        ...new Set([
          ...(existing?.sources || []),
          source
        ])
      ]
    });

    return id;
  }

  function addEdge(
    source,
    target,
    type,
    evidenceSource,
    reference = null,
    label = type
  ) {
    if (!source || !target || source === target) return;

    if (!nodes.has(source) || !nodes.has(target)) return;

    const id = JSON.stringify([
      source,
      target,
      type,
      label
    ]);

    const existing = edges.get(id);

    const evidence = {
      source: evidenceSource,
      reference
    };

    const edge = {
      id,
      source,
      target,
      type,
      label,
      evidence: [
        ...(existing?.evidence || []),
        evidence
      ]
    };

    edges.set(id, edge);

    const key = pairKey(source, target);
    const pairEdges = edgesByPair.get(key) || new Map();

    pairEdges.set(id, edge);
    edgesByPair.set(key, pairEdges);
  }

  function addIssue(issue, source = 'jira') {
    if (!issue?.key && !issue?.id) return null;

    const id = issue.key
      ? `issue:${issue.key}`
      : `graph-issue:${issue.id}`;

    return addNode(
      id,
      'ISSUE',
      issue.key || issue.title || issue.id,
      issue,
      source
    );
  }

  function addPerson(person, source = 'jira') {
    if (!person?.accountId) return null;

    return addNode(
      `person:${person.accountId}`,
      'PERSON',
      person.displayName || 'Unknown person',
      person,
      source
    );
  }

  // 1. Root issue
  const rootId = addIssue(jira.issue);

  // 2. Project
  if (jira.project?.id) {
    const projectId = addNode(
      `project:${jira.project.id}`,
      'PROJECT',
      jira.project.name,
      jira.project
    );

    addEdge(
      rootId,
      projectId,
      'PART_OF',
      'jira',
      jira.issue.key
    );
  }

  // 3. Assignee and reporter
  const assigneeId = addPerson(jira.people.assignee);
  const reporterId = addPerson(jira.people.reporter);

  addEdge(
    rootId,
    assigneeId,
    'ASSIGNED_TO',
    'jira',
    jira.issue.key
  );

  addEdge(
    rootId,
    reporterId,
    'REPORTED_BY',
    'jira',
    jira.issue.key
  );

  // 4. Components
  for (const component of jira.components || []) {
    const id = addNode(
      `component:${component.id}`,
      'COMPONENT',
      component.name,
      component
    );

    addEdge(
      rootId,
      id,
      'HAS_COMPONENT',
      'jira',
      component.id
    );
  }

  // 5. Fix versions
  for (const version of jira.releases.fixVersions || []) {
    const id = addNode(
      `release:${version.id}`,
      'RELEASE',
      version.name,
      version
    );

    addEdge(
      rootId,
      id,
      'TARGETS_RELEASE',
      'jira',
      version.id
    );
  }

  // 6. Affected versions
  for (const version of jira.releases.affectedVersions || []) {
    const id = addNode(
      `release:${version.id}`,
      'RELEASE',
      version.name,
      version
    );

    addEdge(
      rootId,
      id,
      'AFFECTS_VERSION',
      'jira',
      version.id
    );
  }

  // 7. Parent issue
  if (jira.relationships.parent) {
    const parentId = addIssue(jira.relationships.parent);

    addEdge(
      rootId,
      parentId,
      'CHILD_OF',
      'jira',
      jira.issue.key
    );
  }

  // 8. Subtasks
  for (const subtask of jira.relationships.subtasks || []) {
    const id = addIssue(subtask);

    addEdge(
      rootId,
      id,
      'HAS_SUBTASK',
      'jira',
      subtask.key
    );
  }

  // 9. Linked issues
  for (const link of jira.relationships.linkedIssues || []) {
    const id = addIssue(link.target);

    addEdge(
      rootId,
      id,
      'ISSUE_LINK',
      'jira',
      link.id,
      link.relationship || 'Related issue'
    );
  }

  // 10. Teamwork Graph ownership
  if (graph?.status === 'collected') {
    const ownerId = addPerson(
      graph.ownership,
      'teamworkGraph'
    );

    for (const team of graph.ownership.teams || []) {
      const teamId = addNode(
        `team:${team.id}`,
        'TEAM',
        team.name,
        team,
        'teamworkGraph'
      );

      addEdge(
        ownerId,
        teamId,
        'MEMBER_OF',
        'teamworkGraph',
        team.id
      );
    }

    // Other work assigned to the same person
    for (const work of graph.assignedWork || []) {
      const workId = addIssue(
        work,
        'teamworkGraph'
      );

      addEdge(
        workId,
        ownerId,
        'ASSIGNED_TO',
        'teamworkGraph',
        work.id
      );
    }
  }


// Issue-centric Teamwork Graph relationships

const issueGraph = snapshot.context.issueGraph;

const relationshipLabels = {
  LINKED_GOAL: 'Linked goal',
  LINKED_PULL_REQUEST: 'Linked pull request',
  LINKED_DEPLOYMENT: 'Linked deployment',
  LINKED_DESIGN: 'Linked design'
};

// Pull requests are normally drawn from the development context, which
// also covers connected issues. Only skip an issue-graph PR when the
// development context really contains it; otherwise (for example when
// development discovery failed) the root issue's PRs would vanish.
const developmentPullRequestIds = new Set(
  (snapshot.context.developmentContext?.pullRequests || [])
    .map(pr => pr.id)
);

if (issueGraph?.relationships) {
  for (const collection of Object.values(
    issueGraph.relationships
  )) {
    if (collection.status !== 'collected') {
      continue;
    }

    for (const item of collection.items || []) {

      if (
        item.type === 'PULL_REQUEST' &&
        developmentPullRequestIds.has(item.id)
      ) {
        continue;
      }

      const entityId = addNode(
        `external:${item.id}`,
        item.type,
        item.title ||
          item.name ||
          `${item.type.replaceAll('_', ' ')} ${item.id.split('/').pop()}`,
        item,
        'teamworkGraph'
      );

      addEdge(
        rootId,
        entityId,
        item.relationship,
        'teamworkGraph',
        item.id,
        relationshipLabels[item.relationship] ||
          item.relationship
      );
    }
  }
}


// Multi-hop dependency relationships

const traversal =
  snapshot.context.dependencyTraversal;

if (traversal) {
  const knownLinkIds = new Set(
    jira.relationships.linkedIssues
      .map(link => link.id)
      .filter(Boolean)
      .map(String)
  );

  for (const issue of traversal.issues) {
    if (issue.key === jira.issue.key) continue;

    const nodeId = addIssue(issue, 'jira');

    if (!nodeId) continue;

    const existing = nodes.get(nodeId);

    // Enrich existing graph nodes with full
    // dependency context without creating duplicates.

    const populatedFields = Object.fromEntries(
      Object.entries(issue).filter(
        ([, value]) => value !== null &&
          value !== undefined
      )
    );

    nodes.set(nodeId, {
      ...existing,

      data: {
        ...existing.data,
        ...populatedFields,

        depth: issue.depth,
        discoveryPath: issue.path
      }
    });

    if (issue.assignee?.accountId) {
      const ownerId = addPerson(issue.assignee);

      addEdge(
        nodeId,
        ownerId,
        'ASSIGNED_TO',
        'jira',
        issue.key
      );
    }
  }

  for (const link of traversal.relationships) {
    // Direct root relationships were already added.
    if (
      link.linkId &&
      knownLinkIds.has(String(link.linkId))
    ) {
      continue;
    }

    const sourceId = `issue:${link.sourceKey}`;
    const targetId = `issue:${link.targetKey}`;

    addEdge(
      sourceId,
      targetId,
      'ISSUE_LINK',
      'jira',
      link.linkId,
      link.relationship || 'Related issue'
    );

    if (link.linkId) {
      knownLinkIds.add(String(link.linkId));
    }
  }
}


// Confluence documentation relationships

const confluence = snapshot.context.confluence;

for (const document of confluence?.documents || []) {
  const documentId = addNode(
    `document:confluence:${document.id}`,
    'DOCUMENT',
    document.title,
    document,
    'confluence'
  );

  addEdge(
    rootId,
    documentId,
    document.relationship,
    'confluence',
    document.id,

    document.explicitIssueMention
      ? 'Mentioned in document'
      : 'Potentially related document'
  );
}

// Development context relationships

const development =
  snapshot.context.developmentContext;

for (const pr of development?.pullRequests || []) {
  const prId = addNode(
    `external:${pr.id}`,

    'PULL_REQUEST',

    pr.title ||
      `Pull request ${pr.displayId || pr.id}`,

    pr,

    'teamworkGraph'
  );

  for (const issueKey of pr.linkedIssues || []) {
    addEdge(
      `issue:${issueKey}`,
      prId,
      'LINKED_PULL_REQUEST',
      'teamworkGraph',
      pr.id,
      'Linked pull request'
    );
  }
}

for (
  const repository of
  development?.repositories || []
) {
  const repositoryId = addNode(
    `repository:${repository.id}`,
    'REPOSITORY',

    `Repository ${
      repository.id.split('/').pop()
    }`,

    repository,

    'teamworkGraph'
  );

  for (
    const pullRequestId of
    repository.pullRequestIds || []
  ) {
    addEdge(
      `external:${pullRequestId}`,
      repositoryId,

      'PART_OF_REPOSITORY',

      'teamworkGraph',

      repository.id,

      'Part of repository'
    );
  }
}

// Operational incident context

const operational =
  snapshot.context.jiraServiceManagement;

for (
  const incident of
  operational?.incidents || []
) {
  const incidentId = `issue:${incident.key}`;

  const existing = nodes.get(incidentId);

  if (existing) {
    nodes.set(incidentId, {
      ...existing,

      type: 'INCIDENT',

      data: {
        ...existing.data,
        ...incident
      },

      sources: [
        ...new Set([
          ...(existing.sources || []),
          'jiraServiceManagement'
        ])
      ]
    });

  } else {
    addNode(
      incidentId,

      'INCIDENT',

      incident.key,

      incident,

      'jiraServiceManagement'
    );
  }

  for (
    const linkedKey of
    incident.linkedIssues || []
  ) {
    const linkedId = `issue:${linkedKey}`;

    if (!nodes.has(linkedId)) {
      continue;
    }

    const pairEdges = edgesByPair.get(
      pairKey(linkedId, incidentId)
    );

    const existingRelationship = pairEdges
      ? pairEdges.values().next().value
      : undefined;

    if (existingRelationship) {
      existingRelationship.evidence = [
        ...(existingRelationship.evidence || []),

        {
          source: 'jiraServiceManagement',
          reference: incident.key
        }
      ];

    } else {
      addEdge(
        linkedId,
        incidentId,

        'LINKED_INCIDENT',

        'jiraServiceManagement',

        incident.key,

        'Linked incident'
      );
    }
  }

  if (
    !existing &&
    incident.linkedIssues.length === 0 &&
    incident.discovery.relationship ===
      'POTENTIALLY_RELATED_INCIDENT'
  ) {
    addEdge(
      rootId,
      incidentId,

      'POTENTIALLY_RELATED_INCIDENT',

      'jiraServiceManagement',

      incident.key,

      'Potentially related incident'
    );
  }
}


// Affected service relationships

for (const service of operational?.services || []) {
  const serviceId = addNode(
    `service:${service.id}`,

    'SERVICE',

    service.name ||
      `Service ${service.id.split('/').pop().slice(0, 8)}`,

    service,

    'jiraServiceManagement'
  );

  for (
    const incidentKey of
    service.affectedIncidentKeys || []
  ) {
    addEdge(
      `issue:${incidentKey}`,

      serviceId,

      'AFFECTS_SERVICE',

      'jiraServiceManagement',

      service.id,

      'Affects service'
    );
  }
}

// Assets infrastructure dependency relationships.

const infrastructureDependencies =
  snapshot.context.jiraServiceManagement
    ?.serviceDependencies?.relationships || [];

for (const dependency of infrastructureDependencies) {

  addEdge(
    `service:${dependency.sourceServiceId}`,

    `service:${dependency.targetServiceId}`,

    'DEPENDS_ON',

    'assets',

    dependency.evidence,

    'Depends on'
  );

}

// Independently discovered historical knowledge.

const historicalCandidates =
  snapshot.context.historicalKnowledge
    ?.candidates || [];

for (const candidate of historicalCandidates) {

  const historicalNodeId =
    `issue:${candidate.key}`;

  addNode(
    historicalNodeId,

    'HISTORICAL_ISSUE',

    `${candidate.key} — ${candidate.summary}`,

    {
      ...candidate,

      discoveryMethod:
        'historicalKnowledge',

      explicitlyLinked: false,

      retrievalEvidence:
        candidate.retrievalEvidence
    },

    'historicalKnowledge'
  );

  addEdge(
    rootId,

    historicalNodeId,

    'POTENTIALLY_RELATED_HISTORICAL_ISSUE',

    'historicalKnowledge',

    candidate.retrievalEvidence,

    'Historical match'
  );

}

// Bitbucket code-intelligence entities (repositories, PRs, files, symbols
// and resolved local imports). IDs are stable and merged through addNode /
// addEdge so existing PR/repository entities are never duplicated.
if (snapshot.context?.codeContext) {
  const codeGraph = buildCodeGraphEntities(snapshot.context.codeContext);

  for (const node of codeGraph.nodes) {
    addNode(
      node.id,
      node.type,
      node.label,
      node.data || {},
      'bitbucket'
    );
  }

  for (const edge of codeGraph.edges) {
    addEdge(
      edge.source,
      edge.target,
      edge.type,
      'bitbucket',
      edge.evidence?.[0]?.reference ?? null,
      edge.label || edge.type
    );
  }

  // Connect manually associated repositories (which have no linked pull
  // request) to the change root so the code hierarchy is reachable in the
  // context graph and cannot become an isolated, invisible component.
  for (const node of codeGraph.nodes) {
    if (node.type !== 'REPOSITORY') continue;
    addEdge(
      rootId,
      node.id,
      'LINKED_REPOSITORY',
      'bitbucket',
      node.data?.uuid || node.data?.slug || node.label,
      'Code repository'
    );
  }
}

  const nodeList = Array.from(nodes.values());
  const edgeList = Array.from(edges.values());

  const countsByType = {};

  for (const node of nodeList) {
    countsByType[node.type] =
      (countsByType[node.type] || 0) + 1;
  }

  return {
    schemaVersion: '1.0.0',
    rootId,
    generatedAt: new Date().toISOString(),

    nodes: nodeList,
    edges: edgeList,

    statistics: {
      nodeCount: nodeList.length,
      edgeCount: edgeList.length,
      countsByType
    }
  };
}
