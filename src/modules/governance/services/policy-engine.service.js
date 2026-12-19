/**
 * M3 policy engine — deterministic governance rules.
 *
 * Decides which governance requirements apply to a change from:
 *   - the M0 context snapshot (issue, people, teams, documents, services),
 *   - the M1 Blast Radius result (dependencies, services, code footprint),
 *   - the M2 Incident Memory result (historical incidents and the
 *     prevention checks derived from them),
 *   - the effective governance policy.
 *
 * No AI or scoring is involved: each rule is a fixed condition over these
 * inputs. The evaluation time is passed in (`now`) so that age-based rules
 * are reproducible.
 *
 * Output "requirements" are not obligations yet: obligation.service.js
 * turns them into tracked obligations with stable identifiers.
 *
 * Distinctions kept on every requirement (`basis`):
 *   observed          — a fact read from Jira/Confluence/JSM (e.g. an open
 *                       blocker, a document's revision date),
 *   historical-match  — contextual similarity to past incidents (M2); not
 *                       proof that this change causes the same failure,
 *   policy            — required by project policy for this kind of change,
 *   unknown           — the data needed to decide was missing.
 */

import {
  RULES,
  RULE_DEFINITIONS,
  EVIDENCE_TYPES,
  meetsThreshold,
  maxSeverity,
  OPERATIONAL_DOCUMENT_PATTERN
} from '../config/governance.config.js';

import {
  codeSourceFileNodeId
} from '../../code-intelligence/services/graph-overlay.service.js';


const USABLE = new Set(['completed', 'partial']);

const DAY_MS = 24 * 60 * 60 * 1000;

// M2 finding categories that describe relevant history.
const HISTORICAL_FINDING_CATEGORIES = new Set([
  'previous-incident',
  'prior-failure',
  'recurrence-alert',
  'recurrence-after-fix'
]);

// Documents whose failure modes are operationally sensitive.
const HIGH_IMPACT_DOCUMENT_PATTERN =
  /\b(runbooks?|playbooks?|recovery|disaster|rollback|failover|on-?call|incident response)\b/i;


function isUsable(result) {
  return Boolean(result) && USABLE.has(result.status);
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function clip(value, max = 300) {
  if (typeof value !== 'string') return value ?? null;
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}


/**
 * Owner candidates from authorised context. Owners are only ever taken
 * from Jira data; nothing is invented.
 */
function personFrom(user, source) {
  if (!user?.accountId) return null;

  return {
    accountId: user.accountId,
    displayName: user.displayName ?? null,
    source
  };
}


/**
 * Parses a JSM service owner, which may be a string or an object.
 */
function parseTeam(owner) {
  if (!owner) return null;

  if (typeof owner === 'string') {
    const name = owner.trim();
    return name ? { id: null, name } : null;
  }

  if (typeof owner === 'object') {
    const id = owner.id ?? owner.teamId ?? null;
    const name = owner.name ?? owner.displayName ?? owner.teamName ?? null;

    return id || name ? { id: id ? String(id) : null, name: name ? String(name) : null } : null;
  }

  return null;
}

function teamKey(team) {
  return team.id ? `id:${team.id}` : `name:${String(team.name).toLowerCase()}`;
}

function sameTeam(a, b) {
  if (a.id && b.id) return a.id === b.id;
  if (a.name && b.name) return a.name.toLowerCase() === b.name.toLowerCase();
  return false;
}

/**
 * Change approvers recorded on a JSM service, as people with account IDs.
 */
function parseApprovers(value) {
  if (!Array.isArray(value)) return [];

  return value
    .map(item => {
      if (typeof item === 'string') return { accountId: item, displayName: null };
      if (item?.accountId) return { accountId: item.accountId, displayName: item.displayName ?? item.name ?? null };
      return null;
    })
    .filter(Boolean)
    .slice(0, 10);
}


function limitation(code, message, affects) {
  return {
    id: `m3:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
    source: 'M3',
    code,
    message,
    affects
  };
}


/**
 * Builds one requirement. `subject` makes the deduplication key unique
 * within the rule.
 */
function requirement(ruleKey, subject, fields) {
  return {
    dedupKey: `${ruleKey}:${subject}`,
    ruleKey,
    category: RULE_DEFINITIONS[ruleKey].category,
    sourceFindingIds: [],
    evidenceRefs: [],
    entityIds: [],
    suggestedOwner: null,
    team: null,
    facts: {},
    ...fields
  };
}


// ---------------------------------------------------------------------
// RULE 1 — Prior historical incident (M2)
// ---------------------------------------------------------------------

function evaluatePriorIncidents({ m2, policy, owner, team }) {
  const threshold = policy.severityThresholds[RULES.PRIOR_HISTORICAL_INCIDENT];

  // Only HISTORICAL records are past incidents or failures. Downstream
  // and open related records (raised after the change) never are.
  const historicalKeys = new Set(
    (m2.data?.historicalMatches || [])
      .filter(record => record?.recordClass === 'HISTORICAL' && record.key)
      .map(record => record.key)
  );

  const findings = (m2.findings || []).filter(finding =>
    HISTORICAL_FINDING_CATEGORIES.has(finding.category) &&
    meetsThreshold(finding.severity, threshold)
  );

  const requirements = [];
  const usedFindings = new Set();

  for (const check of m2.data?.preventionChecks || []) {
    if (!check?.id) continue;

    const triggering = findings.filter(finding =>
      (finding.preventionCheckIds || []).includes(check.id)
    );

    const historicalSources = (check.sourceRecordKeys || [])
      .filter(key => historicalKeys.has(key));

    if (triggering.length === 0 || historicalSources.length === 0) continue;

    triggering.forEach(finding => usedFindings.add(finding.id));

    const coverage = check.coverage?.status || 'unknown';

    requirements.push(requirement(RULES.PRIOR_HISTORICAL_INCIDENT, `prevention:${check.mechanism || check.id}`, {
      severity: maxSeverity(triggering.map(finding => finding.severity)),
      basis: 'historical-match',
      sourceModule: 'M2',
      title: `Prevention check: ${clip(check.title, 150)}`,
      description:
        `Relevant past ${plural(historicalSources.length, 'record')} ` +
        `(${historicalSources.join(', ')}) involved ${check.mechanismLabel || 'a related failure mechanism'}. ` +
        'This is a historical match, not proof that this change causes the same failure.',
      recommendation: clip(check.check, 600),
      completionCriteria: [
        clip(check.check, 600),
        `Evidence: ${clip(check.expectedEvidence, 300) || 'passing test evidence for this scenario'}`,
        'The evidence is verified by someone other than the person who submitted it.'
      ].filter(Boolean),
      requiredEvidence: [{
        id: 'prevention-evidence',
        description: clip(check.expectedEvidence, 300) || 'Passing test evidence for this scenario.',
        acceptedTypes: [
          EVIDENCE_TYPES.TEST_EXECUTION,
          EVIDENCE_TYPES.JIRA_ISSUE,
          EVIDENCE_TYPES.CONFLUENCE_PAGE,
          EVIDENCE_TYPES.OTHER
        ]
      }],
      sourceFindingIds: triggering.map(finding => finding.id),
      evidenceRefs: unique([
        ...(check.evidenceRefs || []),
        ...triggering.flatMap(finding => finding.evidenceRefs || [])
      ]),
      entityIds: unique(triggering.flatMap(finding => finding.graphNodeIds || [])),
      suggestedOwner: owner,
      team,
      facts: {
        mechanism: check.mechanism || null,
        historicalRecordKeys: historicalSources,
        upstreamCoverage: coverage,
        coverageWorkItems: (check.coverage?.workItems || []).map(item => item.key).filter(Boolean)
      }
    }));
  }

  // Relevant past incidents with no prevention check: confirm the fix.
  for (const finding of findings) {
    if (usedFindings.has(finding.id)) continue;
    if (!['previous-incident', 'prior-failure', 'recurrence-after-fix'].includes(finding.category)) continue;

    requirements.push(requirement(RULES.PRIOR_HISTORICAL_INCIDENT, `record:${finding.id}`, {
      severity: finding.severity,
      basis: 'historical-match',
      sourceModule: 'M2',
      title: `Confirm the previous fix still holds: ${clip(finding.title, 150)}`,
      description:
        `${clip(finding.description, 400) || finding.title} ` +
        'This is a historical match, not proof that this change causes the same failure.',
      recommendation: clip(finding.recommendation, 600) ||
        'Review how the past problem was resolved and confirm the fix still holds for this change.',
      completionCriteria: [
        'The previous fix has been reviewed against this change.',
        'Evidence (a test run, review record or linked work) shows the fix still holds.',
        'The evidence is verified by someone other than the person who submitted it.'
      ],
      requiredEvidence: [{
        id: 'fix-still-holds',
        description: 'Evidence that the previous fix still holds for this change.',
        acceptedTypes: [
          EVIDENCE_TYPES.TEST_EXECUTION,
          EVIDENCE_TYPES.JIRA_ISSUE,
          EVIDENCE_TYPES.CONFLUENCE_PAGE,
          EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT,
          EVIDENCE_TYPES.OTHER
        ]
      }],
      sourceFindingIds: [finding.id],
      evidenceRefs: unique(finding.evidenceRefs || []),
      entityIds: unique(finding.graphNodeIds || []),
      suggestedOwner: owner,
      team,
      facts: { relationship: finding.relationship || null }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// RULE 2 — Stale documentation (M0 documents, M1 footprint)
// ---------------------------------------------------------------------

function evaluateDocumentation({ snapshot, m1, policy, now, owner, team, limitations, observations }) {
  const confluence = snapshot?.context?.confluence;
  const threshold = policy.severityThresholds[RULES.STALE_DOCUMENTATION];

  if (!confluence || confluence.status === 'failed' || confluence.status === 'unavailable') {
    limitations.push(limitation(
      'DOCUMENTATION_UNAVAILABLE',
      'Confluence documentation could not be read, so documentation currency was not assessed.',
      [RULES.STALE_DOCUMENTATION]
    ));
    return [];
  }

  const m1DocumentIds = new Set(
    (m1?.data?.footprint?.documents || []).map(document => String(document.id))
  );

  const m1EvidenceIds = new Set((m1?.evidence || []).map(item => item.id));

  const requirements = [];

  for (const document of confluence.documents || []) {
    if (!document?.id) continue;

    const id = String(document.id);

    // Only documentation explicitly linked to the change counts.
    if (document.explicitIssueMention !== true && !m1DocumentIds.has(id)) continue;

    // Only architectural or operational material is in scope.
    if (!OPERATIONAL_DOCUMENT_PATTERN.test(document.title || '')) continue;

    const updated = Date.parse(document.updatedAt || '');
    const knownAge = Number.isFinite(updated);

    observations.documentRevisions[id] = knownAge ? new Date(updated).toISOString() : null;

    const ageDays = knownAge ? Math.floor((Date.parse(now) - updated) / DAY_MS) : null;

    let severity;
    let basis;

    if (knownAge && ageDays > policy.staleDocumentDays) {
      severity = HIGH_IMPACT_DOCUMENT_PATTERN.test(document.title || '') ? 'medium' : 'low';
      basis = 'observed';
    } else if (!knownAge && policy.reviewDocumentsWithUnknownAge) {
      severity = 'unknown';
      basis = 'unknown';
    } else {
      continue;
    }

    if (!meetsThreshold(severity, threshold)) continue;

    const evidenceRef = `evidence:confluence-document:${id}`;

    requirements.push(requirement(RULES.STALE_DOCUMENTATION, `document:${id}`, {
      severity,
      basis,
      sourceModule: m1DocumentIds.has(id) ? 'M1' : 'M0',
      title: `Review documentation: ${clip(document.title, 150)}`,
      description: knownAge
        ? `"${clip(document.title, 150)}" is linked to this change and was last revised ${ageDays} days ago, ` +
          `older than the policy limit of ${policy.staleDocumentDays} days. It may not reflect this change.`
        : `"${clip(document.title, 150)}" is linked to this change, but its last revision date is unknown, ` +
          'so it cannot be confirmed as current.',
      recommendation: 'Review the page against this change and update it where needed.',
      completionCriteria: [
        'The page has been reviewed against this change.',
        'A revision of the page (or a recorded review) is attached as evidence and verified.'
      ],
      requiredEvidence: [{
        id: 'reviewed-revision',
        description: 'A reviewed revision of the Confluence page.',
        acceptedTypes: [EVIDENCE_TYPES.CONFLUENCE_PAGE]
      }],
      evidenceRefs: m1EvidenceIds.has(evidenceRef) ? [evidenceRef] : [],
      entityIds: [`document:confluence:${id}`],
      suggestedOwner: owner,
      team,
      facts: {
        documentId: id,
        documentTitle: clip(document.title, 200),
        webUrl: document.webUrl || null,
        lastRevisedAt: knownAge ? new Date(updated).toISOString() : null,
        ageDays,
        thresholdDays: policy.staleDocumentDays
      }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// RULE 3 — Cross-team review (M1 services, JSM ownership, team data)
// ---------------------------------------------------------------------

function evaluateCrossTeam({ snapshot, m1, policy, owner, limitations }) {
  if (!policy.requireCrossTeamReview) return [];

  const threshold = policy.severityThresholds[RULES.CROSS_TEAM_REVIEW];
  const teamwork = snapshot?.context?.teamworkGraph;

  const owningTeams = teamwork?.status === 'collected'
    ? (teamwork.ownership?.teams || []).map(parseTeam).filter(Boolean)
    : [];

  const owningTeamsKnown = owningTeams.length > 0;

  const serviceRecords = new Map(
    (snapshot?.context?.jiraServiceManagement?.services || [])
      .filter(service => service?.id)
      .map(service => [service.id, service])
  );

  const classifications = new Set(policy.crossTeamServiceClassifications);

  const byTeam = new Map();
  const ownerUnknown = [];

  for (const service of m1.data?.services || []) {
    if (!classifications.has(service.classification)) continue;

    const record = serviceRecords.get(service.id);
    const serviceTeam = parseTeam(record?.owner);

    if (!serviceTeam) {
      ownerUnknown.push(service.name || service.id);
      continue;
    }

    if (owningTeamsKnown && owningTeams.some(item => sameTeam(item, serviceTeam))) continue;

    const key = teamKey(serviceTeam);

    if (!byTeam.has(key)) byTeam.set(key, { team: serviceTeam, services: [] });

    byTeam.get(key).services.push({ service, record });
  }

  if (ownerUnknown.length > 0) {
    limitations.push(limitation(
      'SERVICE_OWNER_UNKNOWN',
      `The owning team of ${plural(ownerUnknown.length, 'affected service')} (${ownerUnknown.slice(0, 5).join(', ')}) ` +
        'is not recorded, so cross-team review could not be assessed for them.',
      [RULES.CROSS_TEAM_REVIEW]
    ));
  }

  if (byTeam.size > 0 && !owningTeamsKnown) {
    limitations.push(limitation(
      'OWNING_TEAM_UNKNOWN',
      "The change assignee's team could not be determined, so services owned by other teams are listed for review with unknown severity.",
      [RULES.CROSS_TEAM_REVIEW]
    ));
  }

  const requirements = [];

  for (const [key, { team: serviceTeam, services }] of byTeam) {
    const severity = owningTeamsKnown
      ? maxSeverity(services.map(item => item.service.severity || 'unknown'))
      : 'unknown';

    if (!meetsThreshold(severity, threshold)) continue;

    const teamName = serviceTeam.name || serviceTeam.id;
    const names = services.map(item => item.service.name || item.service.id);

    const reviewers = [];
    const seen = new Set();

    for (const { record } of services) {
      for (const approver of parseApprovers(record?.changeApprovers)) {
        if (seen.has(approver.accountId)) continue;
        seen.add(approver.accountId);
        reviewers.push(approver);
      }
    }

    requirements.push(requirement(RULES.CROSS_TEAM_REVIEW, `team:${key}`, {
      severity,
      basis: owningTeamsKnown ? 'observed' : 'unknown',
      sourceModule: 'M1',
      title: `Cross-team review: ${clip(teamName, 120)}`,
      description:
        `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} in this change's blast radius and owned by ${teamName}` +
        (owningTeamsKnown
          ? `, which is not the change assignee's team (${owningTeams.map(item => item.name || item.id).join(', ')}).`
          : ". The change assignee's team is unknown, so this may or may not be another team."),
      recommendation: `Ask ${teamName} to review the change before it proceeds.`,
      completionCriteria: [
        `A reviewer for ${teamName} has recorded a review of this change.`,
        'The reviewer is not the person who owns or made the change.'
      ],
      requiredEvidence: [{
        id: 'review',
        description: `A recorded review from ${teamName}.`,
        acceptedTypes: [EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT]
      }],
      sourceFindingIds: services
        .map(item => `m1:service:${item.service.id}`)
        .filter(id => (m1.findings || []).some(finding => finding.id === id)),
      evidenceRefs: unique(services.map(item => `evidence:service:${item.service.id}`))
        .filter(ref => (m1.evidence || []).some(entry => entry.id === ref)),
      entityIds: unique(services.map(item => item.service.nodeId)),
      suggestedOwner: owner,
      team: { id: serviceTeam.id, name: teamName },
      facts: {
        reviewingTeam: { id: serviceTeam.id, name: teamName },
        owningTeams: owningTeams.map(item => ({ id: item.id, name: item.name })),
        services: names,
        suggestedReviewers: reviewers
      }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// RULE 4 — Unresolved dependency (M1 blockers)
// ---------------------------------------------------------------------

function evaluateDependencies({ snapshot, m1, policy, observations }) {
  const threshold = policy.severityThresholds[RULES.UNRESOLVED_DEPENDENCY];
  const rootKey = snapshot?.context?.jira?.issue?.key || m1.summary?.rootIssueKey || 'this change';

  const findingsById = new Map((m1.findings || []).map(finding => [finding.id, finding]));

  const ownersByKey = new Map();

  for (const person of m1.data?.stakeholders || []) {
    for (const key of person.issueKeys || []) {
      if (!ownersByKey.has(key)) ownersByKey.set(key, person);
    }
  }

  const requirements = [];

  for (const blocker of m1.data?.blockers || []) {
    if (!blocker?.key) continue;

    observations.dependencyStates[blocker.key] = {
      state: blocker.state || 'unknown',
      status: blocker.status ?? null,
      statusCategory: blocker.statusCategory ?? null
    };

    if (blocker.state === 'resolved') continue;
    if (!blocker.direct && !policy.includeTransitiveDependencies) continue;

    const severity = blocker.state === 'unknown'
      ? 'unknown'
      : (blocker.severity || (blocker.direct ? 'high' : 'medium'));

    if (!meetsThreshold(severity, threshold)) continue;

    const finding = findingsById.get(`m1:prerequisite:${blocker.key}`);
    const assignee = ownersByKey.get(blocker.key);

    const relation = blocker.direct
      ? `${rootKey} is blocked by ${blocker.key}`
      : `${rootKey} depends on ${blocker.key} through ${blocker.path?.join(' → ') || 'other work'}`;

    requirements.push(requirement(RULES.UNRESOLVED_DEPENDENCY, `issue:${blocker.key}`, {
      severity,
      basis: blocker.state === 'unknown' ? 'unknown' : 'observed',
      sourceModule: 'M1',
      title: `Resolve or assess dependency ${blocker.key}${blocker.summary ? ` — ${clip(blocker.summary, 120)}` : ''}`,
      description:
        `${relation}. ${blocker.key} is ` +
        (blocker.state === 'unknown'
          ? 'in an unknown state (its status could not be read).'
          : `unresolved (${blocker.status || 'open'}).`),
      recommendation: `Finish ${blocker.key} before this change proceeds, or record an explicit, authorised assessment of the risk.`,
      completionCriteria: [
        `${blocker.key} reaches a Done status in Jira (checked automatically by ChangeLens).`,
        'Or: an authorised waiver records why the change may proceed without it.'
      ],
      requiredEvidence: [{
        id: 'resolved-status',
        description: `${blocker.key} is resolved in Jira, as checked by ChangeLens.`,
        acceptedTypes: [EVIDENCE_TYPES.JIRA_ISSUE_STATUS]
      }],
      sourceFindingIds: finding ? [finding.id] : [],
      evidenceRefs: unique(finding?.evidenceRefs || []),
      entityIds: unique((blocker.path || [blocker.key]).map(key => `issue:${key}`)),
      suggestedOwner: assignee
        ? personFrom(assignee, `jira-assignee:${blocker.key}`)
        : null,
      team: null,
      facts: {
        dependencyKey: blocker.key,
        direct: blocker.direct === true,
        hops: blocker.hops ?? null,
        path: blocker.path || [],
        state: blocker.state || 'unknown',
        status: blocker.status ?? null
      }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// RULE 5 — Missing validation evidence (policy-required validations)
// ---------------------------------------------------------------------

function evaluateRequiredValidations({ snapshot, m1, policy, owner, team, limitations }) {
  const threshold = policy.severityThresholds[RULES.MISSING_VALIDATION_EVIDENCE];
  const requirements = [];

  const pullRequests = m1?.data?.footprint?.pullRequests || [];
  const development = snapshot?.context?.developmentContext;
  const unreleased = m1?.summary?.footprint?.unreleasedReleases ?? 0;
  const codeContext = snapshot?.context?.codeContext?.provider === 'bitbucket'
    ? snapshot.context.codeContext
    : null;
  const changedCodeFiles = (codeContext?.changedFiles || []).length;

  for (const validation of policy.requiredValidations) {
    let applies = false;
    let facts = {};

    if (validation.appliesWhen === 'always') {
      applies = true;
    } else if (validation.appliesWhen === 'code-change') {
      if (pullRequests.length > 0 || changedCodeFiles > 0) {
        applies = true;
        facts = {
          pullRequests: pullRequests.slice(0, 10).map(item => item.title || item.id).filter(Boolean),
          ...(changedCodeFiles > 0
            ? {
                changedCodeFiles,
                changedFilePaths: (codeContext.changedFiles || [])
                  .slice(0, 10)
                  .map(file => file.path || file.newPath || file.oldPath)
                  .filter(Boolean)
              }
            : {})
        };
      } else if (!development || development.status !== 'collected') {
        limitations.push(limitation(
          'DEVELOPMENT_CONTEXT_UNAVAILABLE',
          `Code changes could not be read, so "${validation.title}" could not be assessed.`,
          [RULES.MISSING_VALIDATION_EVIDENCE]
        ));
      }
    } else if (validation.appliesWhen === 'unreleased-release') {
      applies = unreleased > 0;
      facts = { unreleasedReleases: unreleased };
    }

    if (!applies || !meetsThreshold(validation.severity, threshold)) continue;

    requirements.push(requirement(RULES.MISSING_VALIDATION_EVIDENCE, `validation:${validation.id}`, {
      severity: validation.severity,
      basis: 'policy',
      sourceModule: 'M3',
      title: validation.title,
      description:
        'Project policy requires evidence for this validation activity' +
        (validation.appliesWhen === 'code-change'
          ? ` because the change includes code (${pullRequests.length > 0
              ? plural(pullRequests.length, 'pull request')
              : plural(changedCodeFiles, 'changed code file')}).`
          : '.') +
        ' No accepted evidence has been recorded yet.',
      recommendation: 'Attach a reference to the validation run and have it verified.',
      completionCriteria: [
        'A reference to the validation activity is attached.',
        'The evidence is accessible and verified by someone other than the person who submitted it.'
      ],
      requiredEvidence: [{
        id: 'validation-evidence',
        description: `Evidence for: ${validation.title}.`,
        acceptedTypes: validation.acceptedEvidenceTypes
      }],
      suggestedOwner: owner,
      team,
      facts: { validationId: validation.id, appliesWhen: validation.appliesWhen, ...facts }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// RULE 6 �?" Code risk review (M0 Bitbucket Code Intelligence)
// ---------------------------------------------------------------------

/**
 * Turns high-confidence deterministic code findings into review
 * obligations. Findings are deduplicated by rule + file so repeated rules
 * on the same file create one obligation, not one per changed line.
 */
function evaluateCodeRisks({ snapshot, policy, owner, team, limitations }) {
  const codeContext = snapshot?.context?.codeContext;

  if (!codeContext || codeContext.provider !== 'bitbucket') return null;

  const threshold = policy.severityThresholds[RULES.CODE_RISK_REVIEW];

  if (
    codeContext.status === 'partial' ||
    codeContext.coverage?.truncated === true ||
    codeContext.coverage?.dependencyGraphComplete === false
  ) {
    limitations.push(limitation(
      'CODE_CONTEXT_PARTIAL',
      'Bitbucket code context was partial or bounded, so some code risks may not have been assessed.',
      [RULES.CODE_RISK_REVIEW]
    ));
  }

  if (!['collected', 'partial'].includes(codeContext.status)) {
    limitations.push(limitation(
      'CODE_CONTEXT_UNAVAILABLE',
      'Bitbucket code context was not available, so code risks could not be assessed.',
      [RULES.CODE_RISK_REVIEW]
    ));
    return [];
  }

  const grouped = new Map();

  for (const finding of codeContext.findings || []) {
    if (!finding) continue;

    const severity = String(finding.severity || '').toLowerCase();
    if (!meetsThreshold(severity, threshold)) continue;

    const ruleId = finding.ruleId || finding.category || 'CODE_RISK';
    const filePath = finding.filePath || null;
    const dedupKey = `${ruleId}:${filePath || 'repository'}`;

    const existing = grouped.get(dedupKey);
    const evidence = [
      `evidence:code:finding:${finding.id}`,
      ...(finding.evidenceIds || [])
    ].filter(Boolean);

    if (!existing) {
      grouped.set(dedupKey, {
        severity,
        ruleId,
        filePath,
        findings: [finding],
        evidenceRefs: new Set(evidence)
      });
      continue;
    }

    existing.severity = maxSeverity([existing.severity, severity]);
    existing.findings.push(finding);
    for (const ref of evidence) existing.evidenceRefs.add(ref);
  }

  const requirements = [];

  for (const [dedupKey, group] of grouped) {
    const first = group.findings[0];
    const filePath = group.filePath;
    const targetSymbols = [...new Set(
      (codeContext.changedSymbols || [])
        .filter(symbol => filePath && symbol.filePath === filePath)
        .map(symbol => symbol.name)
        .filter(Boolean)
    )].slice(0, 6);
    const repositoryId = first.repositoryId ||
      codeContext.repositories?.[0]?.id ||
      'unknown';
    const entityIds = filePath
      ? [codeSourceFileNodeId(repositoryId, filePath)]
      : [];

    requirements.push(requirement(RULES.CODE_RISK_REVIEW, dedupKey, {
      severity: group.severity,
      basis: 'observed',
      sourceModule: 'M0',
      title: `Review code risk: ${clip(first.title || group.ruleId, 120)}${filePath ? ` (${clip(filePath, 100)})` : ''}`,
      description:
        `${clip(first.description || first.title || group.ruleId, 500)}` +
        `${filePath ? ` Changed file: ${clip(filePath, 200)}.` : ''}` +
        `${targetSymbols.length > 0 ? ` Changed symbol(s): ${targetSymbols.join(', ')}.` : ''} ` +
        `Deterministic code analysis confidence: ${first.confidence || 'UNKNOWN'}. This is a heuristic finding, not proof of a defect.`,
      recommendation: clip(first.recommendation || 'Review the changed code and record verification evidence.', 600),
      completionCriteria: [
        clip(first.recommendation || 'Review the changed code and address the risk.', 400),
        'Verification evidence (test run, security review or approved change record) is attached and verified.',
        'Someone other than the person who submitted the evidence verifies it.'
      ],
      requiredEvidence: [{
        id: 'code-risk-evidence',
        description: `Evidence that the code risk "${clip(first.title || group.ruleId, 140)}" was reviewed or mitigated.`,
        acceptedTypes: [
          EVIDENCE_TYPES.TEST_EXECUTION,
          EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT,
          EVIDENCE_TYPES.JIRA_ISSUE,
          EVIDENCE_TYPES.OTHER
        ]
      }],
      sourceFindingIds: group.findings.map(finding => finding.id).filter(Boolean),
      evidenceRefs: [...group.evidenceRefs].slice(0, 20),
      entityIds,
      suggestedOwner: owner,
      team,
      facts: {
        codeRuleId: group.ruleId,
        filePath,
        confidence: first.confidence || null,
        changedSymbols: targetSymbols,
        findings: group.findings.map(finding => ({
          id: finding.id || null,
          title: finding.title || null,
          severity: finding.severity || null
        })).slice(0, 10)
      }
    }));
  }

  return requirements;
}


// ---------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------

const RULE_ORDER = [
  RULES.UNRESOLVED_DEPENDENCY,
  RULES.PRIOR_HISTORICAL_INCIDENT,
  RULES.CROSS_TEAM_REVIEW,
  RULES.STALE_DOCUMENTATION,
  RULES.MISSING_VALIDATION_EVIDENCE,
  RULES.CODE_RISK_REVIEW
];


/**
 * Evaluates every enabled rule.
 *
 * @param {object} input
 * @param {object} input.snapshot M0 context snapshot.
 * @param {object} [input.m1]     M1 module result.
 * @param {object} [input.m2]     M2 module result.
 * @param {object} input.policy   Effective (normalised) policy.
 * @param {string} input.now      Evaluation time (ISO 8601).
 *
 * @returns {{
 *   requirements: object[],
 *   limitations: object[],
 *   observations: { dependencyStates: object, documentRevisions: object },
 *   rules: object
 * }}
 */
export function evaluatePolicies({ snapshot, m1 = null, m2 = null, policy, now }) {
  const limitations = [];
  const observations = { dependencyStates: {}, documentRevisions: {} };
  const rules = {};

  const assignee = snapshot?.context?.jira?.people?.assignee;
  const rootKey = snapshot?.context?.jira?.issue?.key || null;

  const owner = personFrom(assignee, rootKey ? `jira-assignee:${rootKey}` : 'jira-assignee');

  const teamwork = snapshot?.context?.teamworkGraph;
  const ownerTeam = teamwork?.status === 'collected'
    ? parseTeam((teamwork.ownership?.teams || [])[0])
    : null;

  const team = ownerTeam ? { id: ownerTeam.id, name: ownerTeam.name } : null;

  const m1Usable = isUsable(m1);
  const m2Usable = isUsable(m2);

  if (!m1Usable) {
    limitations.push(limitation(
      'BLAST_RADIUS_UNAVAILABLE',
      'The blast radius analysis (M1) was unavailable, so dependency and cross-team rules could not run.',
      [RULES.UNRESOLVED_DEPENDENCY, RULES.CROSS_TEAM_REVIEW, RULES.MISSING_VALIDATION_EVIDENCE]
    ));
  }

  if (!m2Usable) {
    limitations.push(limitation(
      'INCIDENT_MEMORY_UNAVAILABLE',
      'The incident history analysis (M2) was unavailable, so historical prevention checks could not run.',
      [RULES.PRIOR_HISTORICAL_INCIDENT]
    ));
  }

  const runners = {
    [RULES.UNRESOLVED_DEPENDENCY]: () => (m1Usable
      ? evaluateDependencies({ snapshot, m1, policy, observations })
      : null),
    [RULES.PRIOR_HISTORICAL_INCIDENT]: () => (m2Usable
      ? evaluatePriorIncidents({ m2, policy, owner, team })
      : null),
    [RULES.CROSS_TEAM_REVIEW]: () => (m1Usable
      ? evaluateCrossTeam({ snapshot, m1, policy, owner, limitations })
      : null),
    [RULES.STALE_DOCUMENTATION]: () =>
      evaluateDocumentation({ snapshot, m1: m1Usable ? m1 : null, policy, now, owner, team, limitations, observations }),
    [RULES.MISSING_VALIDATION_EVIDENCE]: () => (m1Usable
      ? evaluateRequiredValidations({ snapshot, m1, policy, owner, team, limitations })
      : null),
    [RULES.CODE_RISK_REVIEW]: () =>
      evaluateCodeRisks({ snapshot, policy, owner, team, limitations })
  };

  const requirements = [];

  for (const ruleKey of RULE_ORDER) {
    if (policy.enabledRules[ruleKey] === false) {
      rules[ruleKey] = { status: 'disabled-by-policy', requirements: 0 };
      continue;
    }

    if (ruleKey === RULES.CROSS_TEAM_REVIEW && !policy.requireCrossTeamReview) {
      rules[ruleKey] = { status: 'not-required-by-policy', requirements: 0 };
      continue;
    }

    const produced = runners[ruleKey]();

    if (produced === null) {
      rules[ruleKey] = { status: 'not-evaluated', requirements: 0 };
      continue;
    }

    rules[ruleKey] = { status: 'evaluated', requirements: produced.length };
    requirements.push(...produced);
  }

  // Deterministic order and uniqueness by deduplication key.
  const seen = new Set();

  const ordered = requirements
    .filter(item => {
      if (seen.has(item.dedupKey)) return false;
      seen.add(item.dedupKey);
      return true;
    })
    .sort((a, b) =>
      RULE_ORDER.indexOf(a.ruleKey) - RULE_ORDER.indexOf(b.ruleKey) ||
      a.dedupKey.localeCompare(b.dedupKey)
    );

  return {
    requirements: ordered,
    limitations,
    observations,
    rules
  };
}
