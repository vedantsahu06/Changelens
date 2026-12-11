// Module result statuses that carry usable analysis output.
const USABLE_MODULE_STATUSES = new Set([
  'completed',
  'partial'
]);


/**
 * Returns the M1 (Blast Radius) module result when it is usable,
 * otherwise null. Callers fall back to M0-only behaviour when null.
 */
export function selectBlastRadius(snapshot) {

  const result = snapshot?.analysis?.modules?.M1;

  return result && USABLE_MODULE_STATUSES.has(result.status)
    ? result
    : null;

}


// M1 finding severities -> Overview tones.
const SEVERITY_TONES = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  unknown: 'warning'
};


// M1 finding categories -> Evidence tab categories.
const FINDING_EVIDENCE_CATEGORY = {
  'direct-blocker': 'engineering',
  'transitive-blocker': 'engineering',
  'direct-dependent': 'engineering',
  'transitive-dependent': 'engineering',
  'service': 'infrastructure',
  'dependent-service': 'infrastructure'
};


/**
 * Converts decision-relevant M1 findings (high, medium, unknown) into
 * Overview findings. Low and informational findings stay in the Graph
 * and Evidence views to keep the Overview focused.
 */
function blastRadiusFindings(m1) {

  return (m1.findings || [])
    .filter(finding =>
      Object.prototype.hasOwnProperty.call(
        SEVERITY_TONES,
        finding.severity
      ) &&
      Object.prototype.hasOwnProperty.call(
        FINDING_EVIDENCE_CATEGORY,
        finding.category
      )
    )
    .map(finding => ({

      id: finding.id,

      type: finding.category.includes('blocker')
        ? 'blocker'
        : 'impact',

      severity: SEVERITY_TONES[finding.severity],

      title: finding.title,

      description: finding.description,

      evidence: finding.evidenceRefs || [],

      destination: 'evidence',

      evidenceCategory:
        FINDING_EVIDENCE_CATEGORY[finding.category]

    }));

}


export function selectOverview(snapshot) {

  const context = snapshot?.context || {};

  const blastRadius = selectBlastRadius(snapshot);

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


  // Direct blockers come from M1 when available (it interprets link
  // direction and verifies status through the traversal). Otherwise
  // fall back to the explicit "is blocked by" links in M0.

  const directBlockers = blastRadius
    ? blastRadius.data.blockers
      .filter(blocker => blocker.direct)
      .map(blocker => ({
        key: blocker.key,
        summary: blocker.summary || 'Blocking work item',
        status: blocker.status || 'Unknown',
        statusCategory:
          blocker.state === 'unknown'
            ? null
            : blocker.statusCategory,
        resolved: blocker.state === 'resolved'
      }))
    : linkedIssues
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


  if (blastRadius) {

    // M1 supplies direct and transitive blockers, dependent work and
    // affected services, each with its own severity and evidence.
    findings.push(...blastRadiusFindings(blastRadius));

  } else {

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
      null,

    // M1 metrics; null when M1 is unavailable so the UI shows "—"
    // rather than a misleading zero.

    transitiveBlockers: blastRadius
      ? blastRadius.summary.blockers.transitive.unresolved +
        blastRadius.summary.blockers.transitive.unknown
      : null,

    impactSeverity: blastRadius
      ? blastRadius.summary.impactSeverity
      : null,

    impactCoverage: blastRadius
      ? blastRadius.summary.coverage
      : null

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

    blastRadiusAvailable: Boolean(blastRadius),

    graphIntegrity:
      validation?.graphIntegrity || 'unknown',

    validationStatus:
      validation?.status || 'unknown',

    coverageWarnings:
      validation?.warnings || []

  };

}