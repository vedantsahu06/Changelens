export function selectOverview(snapshot) {

  const context = snapshot?.context || {};

  const jira = context.jira;

  const traversal = context.dependencyTraversal;

  const operational = context.jiraServiceManagement;

  const historical = context.historicalKnowledge;

  const validation = snapshot?.validation;


  const linkedIssues =
    jira?.relationships?.linkedIssues || [];


  const discoveredIssues = new Map(
    (traversal?.issues || []).map(issue => [
      issue.key,
      issue
    ])
  );


  // Direct blockers from explicit Jira relationships.
  // Transitive blockers will be supplied by M1.

  const directBlockers = linkedIssues
    .filter(link =>
      String(link.relationship || '')
        .trim()
        .toLowerCase() === 'is blocked by'
    )
    .map(link => {

      const discovered =
        discoveredIssues.get(link.target?.key);

      const statusCategory =
        discovered?.statusCategory ||
        link.target?.statusCategory ||
        null;

      return {

        key: link.target?.key,

        summary:
          discovered?.summary ||
          link.target?.summary ||
          'Blocking work item',

        status:
          discovered?.status ||
          link.target?.status ||
          'Unknown',

        statusCategory,

        resolved:
          statusCategory === 'done'

      };
    });


  const unresolvedBlockers =
    directBlockers.filter(blocker =>
      blocker.statusCategory &&
      !blocker.resolved
    );


  const unknownBlockers =
    directBlockers.filter(blocker =>
      !blocker.statusCategory
    );


  const criticalServices =
    (operational?.services || []).filter(
      service => Number(service.tier) === 1
    );


  const unresolvedIncidents =
    (operational?.incidents || []).filter(
      incident =>
        incident.statusCategory &&
        incident.statusCategory !== 'done'
    );


  const historicalCandidates =
    historical?.candidates || [];


  const findings = [];


  for (const blocker of unresolvedBlockers) {

    findings.push({

      id: `blocker:${blocker.key}`,

      type: 'blocker',

      severity: 'danger',

      title: blocker.summary,

      description:
        `${blocker.key} · Blocking dependency · ${blocker.status}`,

      evidence: [blocker.key],
destination: 'evidence',

evidenceCategory: 'engineering'

    });

  }


  for (const blocker of unknownBlockers) {

    findings.push({

      id: `unknown-blocker:${blocker.key}`,

      type: 'blocker',

      severity: 'warning',

      title: blocker.summary,

      description:
        `${blocker.key} · Blocker status unverified`,

      evidence: [blocker.key],

  destination: 'evidence',

evidenceCategory: 'engineering'

    });

  }


  for (const incident of unresolvedIncidents) {

    findings.push({

      id: `incident:${incident.key}`,

      type: 'incident',

      severity: 'warning',

      title: incident.summary,

      description:
        `${incident.key} · Operational incident · ${incident.status}`,

      evidence: [incident.key],

    destination: 'evidence',

evidenceCategory: 'operational'

    });

  }


  if (historicalCandidates.length > 0) {

    findings.push({

      id: 'historical-matches',

      type: 'historical',

      severity: 'neutral',

      title:
        `${historicalCandidates.length} potentially relevant historical records`,

      description:
        historicalCandidates
          .map(candidate => candidate.key)
          .join(' · '),

      evidence:
        historicalCandidates.map(
          candidate => candidate.key
        ),

  destination: 'evidence',

evidenceCategory: 'historical'

    });

  }


  const metrics = {

    directBlockers: directBlockers.length,

    unresolvedBlockers:
      unresolvedBlockers.length,

    unknownBlockers:
      unknownBlockers.length,

    criticalServices: operational
      ? criticalServices.length
      : null,

    unresolvedIncidents: operational
      ? unresolvedIncidents.length
      : null,

    historicalMatches: historical
      ? historicalCandidates.length
      : null,

    collectedSources:
      validation?.statistics?.collectedSources ??
      null,

    totalSources:
      validation?.statistics?.totalSources ??
      null

  };


  return {

    issue: jira?.issue || null,

    metrics,

    directBlockers,

    unresolvedBlockers,

    unknownBlockers,

    criticalServices,

    unresolvedIncidents,

    historicalCandidates,

    findings,

    graphIntegrity:
      validation?.graphIntegrity || 'unknown',

    validationStatus:
      validation?.status || 'unknown',

    coverageWarnings:
      validation?.warnings || []

  };

}