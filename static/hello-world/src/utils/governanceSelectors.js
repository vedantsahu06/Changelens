/**
 * Pure helpers for the M3 Validation & Governance view: labels, tones,
 * filtering and summary text. Kept free of React so they are easy to test.
 */

export const STATUS_LABELS = {
  REQUIRED: 'Required',
  IN_PROGRESS: 'In progress',
  BLOCKED: 'Blocked',
  PENDING_VERIFICATION: 'Pending verification',
  VERIFIED: 'Verified',
  WAIVED: 'Waived'
};

export const OPEN_STATUSES = ['REQUIRED', 'IN_PROGRESS', 'BLOCKED', 'PENDING_VERIFICATION'];

export const SEVERITY_LABELS = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Info',
  unknown: 'Unknown'
};

export const CATEGORY_LABELS = {
  'prevention-check': 'Prevention check',
  documentation: 'Documentation',
  'cross-team-review': 'Cross-team review',
  dependency: 'Dependency',
  'validation-evidence': 'Validation evidence'
};

export const BASIS_LABELS = {
  observed: 'Observed in Jira / Confluence',
  'historical-match': 'Similar to past incidents (not proof)',
  policy: 'Required by project policy',
  unknown: 'Data unavailable — needs a person to check'
};

export const EVIDENCE_TYPE_LABELS = {
  'jira-issue-status': 'Jira status (checked automatically)',
  'jira-issue': 'Jira issue',
  'confluence-page': 'Confluence page',
  'test-execution': 'Test run',
  'review-acknowledgement': 'Recorded review',
  other: 'Other reference'
};

export const EVIDENCE_STATUS_LABELS = {
  SUBMITTED: 'Awaiting verification',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
  UNKNOWN: 'Could not be checked',
  INACCESSIBLE: 'Not accessible',
  NOT_SATISFIED: 'Not satisfied'
};

// Evidence types people can submit (the rest are recorded by ChangeLens).
export const SUBMITTABLE_TYPES = ['jira-issue', 'confluence-page', 'test-execution', 'other'];

export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'informational', 'unknown'];


export function statusLabel(status) {
  return STATUS_LABELS[status] || status || 'Unknown';
}

export function severityLabel(severity) {
  return SEVERITY_LABELS[severity] || severity || 'Unknown';
}

export function categoryLabel(category) {
  return CATEGORY_LABELS[category] || category || 'Other';
}


/** Card accent colour for an obligation. */
export function obligationTone(obligation) {
  if (obligation.status === 'VERIFIED') return 'success';
  if (obligation.status === 'WAIVED') return 'neutral';
  if (obligation.severity === 'critical' || obligation.severity === 'high') return 'danger';
  if (obligation.severity === 'unknown') return 'historical';
  return 'warning';
}

/** Lozenge class for a status. */
export function statusLozenge(status) {
  if (status === 'VERIFIED') return 'cl-lozenge cl-lozenge-success';
  if (status === 'BLOCKED') return 'cl-lozenge cl-lozenge-danger';
  if (status === 'WAIVED') return 'cl-lozenge';
  return 'cl-lozenge cl-lozenge-info';
}

export function severityClass(severity) {
  return `cl-gov-severity cl-gov-severity-${SEVERITY_LABELS[severity] ? severity : 'unknown'}`;
}


export const EMPTY_FILTERS = {
  severity: '',
  status: '',
  category: '',
  owner: '',
  rule: ''
};

/**
 * Applies the filter selections. `owner` may be '', 'unassigned', 'me',
 * or an account ID; status 'open' matches every open status.
 */
export function filterObligations(obligations, filters, currentAccountId = null) {
  return (obligations || []).filter(item => {
    if (filters.severity && item.severity !== filters.severity) return false;

    if (filters.status === 'open') {
      if (!OPEN_STATUSES.includes(item.status)) return false;
    } else if (filters.status && item.status !== filters.status) {
      return false;
    }

    if (filters.category && item.category !== filters.category) return false;
    if (filters.rule && item.ruleKey !== filters.rule) return false;

    if (filters.owner === 'unassigned' && item.owner?.accountId) return false;
    if (filters.owner === 'me' && (!currentAccountId || item.owner?.accountId !== currentAccountId)) return false;

    if (
      filters.owner &&
      !['unassigned', 'me'].includes(filters.owner) &&
      item.owner?.accountId !== filters.owner
    ) {
      return false;
    }

    return true;
  });
}

/** Distinct values present, for filter menus. */
export function filterOptions(obligations) {
  const list = obligations || [];

  const owners = new Map();

  for (const item of list) {
    if (item.owner?.accountId) {
      owners.set(item.owner.accountId, item.owner.displayName || 'Unnamed person');
    }
  }

  const rules = new Map(list.map(item => [item.ruleKey, item.ruleName || item.ruleKey]));

  return {
    severities: SEVERITY_ORDER.filter(severity => list.some(item => item.severity === severity)),
    statuses: Object.keys(STATUS_LABELS).filter(status => list.some(item => item.status === status)),
    categories: [...new Set(list.map(item => item.category))].filter(Boolean),
    rules: [...rules.entries()].map(([value, label]) => ({ value, label })),
    owners: [...owners.entries()].map(([value, label]) => ({ value, label }))
  };
}


export function ownerText(owner) {
  if (!owner?.accountId) {
    return owner?.team ? `Unassigned (${owner.team})` : 'Unassigned';
  }

  const name = owner.displayName || 'Assigned person';

  return owner.assignmentStatus === 'derived' ? `${name} (suggested from Jira)` : name;
}


/**
 * One-line overall state for headings and the Evidence category list.
 */
export function describeGovernance(overview) {
  if (!overview) return 'Not loaded';
  if (!overview.evaluated) return 'Not evaluated yet';

  const summary = overview.summary || {};

  if (summary.total === 0) return 'No governance obligations';

  const parts = [];

  if (summary.open > 0) parts.push(`${summary.open} open`);
  if (summary.openCritical > 0) parts.push(`${summary.openCritical} critical`);
  if (summary.openHigh > 0) parts.push(`${summary.openHigh} high`);
  if (summary.verified > 0) parts.push(`${summary.verified} verified`);
  if (summary.waived > 0) parts.push(`${summary.waived} waived`);

  return parts.join(' · ') || `${summary.total} obligations`;
}


export function formatDate(value) {
  if (!value) return '—';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '—';

  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}


/** Name for an account ID, from the people known to the overview. */
export function personName(accountId, people = [], currentAccountId = null) {
  if (!accountId) return 'Unknown';
  if (accountId === 'system' || String(accountId).startsWith('system:')) return 'ChangeLens';
  if (currentAccountId && accountId === currentAccountId) return 'You';

  return people.find(person => person.accountId === accountId)?.displayName || 'A team member';
}


function lifecycleOf(obligation) {
  return String(obligation?.lifecycleStatus || obligation?.status || '').toUpperCase();
}


export function openGovernanceObligations(result) {
  return (result?.data?.obligations || []).filter(obligation =>
    OPEN_STATUSES.includes(lifecycleOf(obligation))
  );
}


/**
 * Graph overlay for M3 obligations that are still open and reference
 * entities in the M0 context graph. Verified and waived obligations are
 * not highlighted. Returns null when there is nothing to map.
 */
export function selectGovernanceGraphOverlay(result, graph = null) {
  const open = openGovernanceObligations(result);
  const perNode = new Map();

  for (const obligation of open) {
    for (const nodeId of obligation.entityIds || []) {
      if (!nodeId) continue;
      if (!perNode.has(nodeId)) perNode.set(nodeId, []);
      perNode.get(nodeId).push(obligation);
    }
  }

  const graphNodes = graph && Array.isArray(graph.nodes)
    ? new Set(graph.nodes.map(node => node.id))
    : null;

  const annotations = [];
  const highlightedNodeIds = [];

  for (const [nodeId, obligations] of perNode.entries()) {
    if (graphNodes && !graphNodes.has(nodeId)) continue;

    const worst = [...obligations].sort((left, right) =>
      SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity)
    )[0];

    const worstStatus = obligations
      .map(lifecycleOf)
      .sort((left, right) => OPEN_STATUSES.indexOf(left) - OPEN_STATUSES.indexOf(right))[0];

    const label = obligations.length === 1
      ? `${severityLabel(worst.severity)} · ${statusLabel(worstStatus)}`
      : `${obligations.length} obligations · ${statusLabel(worstStatus)}`;

    highlightedNodeIds.push(nodeId);

    annotations.push({
      targetType: 'node',
      targetId: nodeId,
      nodeId,
      kind: 'governance-obligation',
      severity: worst.severity || 'unknown',
      label
    });
  }

  if (highlightedNodeIds.length === 0) return null;

  const highlighted = new Set(highlightedNodeIds);

  // ContextGraph always keeps the root change visible in focused mode, so
  // an edge from the highlighted entity to the root is part of the view.
  const edgeNodes = new Set([...highlighted, graph?.rootId].filter(Boolean));

  const highlightedEdgeIds = graph && Array.isArray(graph.edges)
    ? graph.edges
      .filter(edge => edgeNodes.has(edge.source) && edgeNodes.has(edge.target))
      .slice(0, 80)
      .map(edge => edge.id)
    : [];

  return { highlightedNodeIds, highlightedEdgeIds, annotations };
}


/** Open obligations that cannot be shown on the context graph. */
export function selectUnmappedGovernanceObligations(result, graph) {
  const nodeIds = new Set((graph?.nodes || []).map(node => node.id));

  return openGovernanceObligations(result)
    .filter(obligation =>
      !(obligation.entityIds || []).some(id => nodeIds.has(id))
    )
    .map(obligation => ({
      id: obligation.id,
      title: obligation.title,
      ruleName: obligation.ruleName,
      severityLabel: severityLabel(obligation.severity),
      statusLabel: statusLabel(lifecycleOf(obligation))
    }));
}
