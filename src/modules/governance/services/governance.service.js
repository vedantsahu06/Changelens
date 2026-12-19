/**
 * M3 governance service — every governance operation.
 *
 * The request layer (governance-request.service.js) authenticates the
 * caller, verifies issue access and resolves the caller's permissions;
 * this service receives that verified context and enforces the business
 * rules:
 *
 *   read        overview, filtered list, obligation detail
 *   evaluate    run the policy engine and merge into stored state
 *   lifecycle   assign owner, change status, submit / verify evidence,
 *               acknowledge, waive
 *   mitigation  create a linked Jira task (idempotent)
 *   policy      read / update the project policy
 *
 * Authorization model (Jira permissions of the calling user):
 *   view (Browse projects)   read; record a review as an independent reviewer
 *   edit (Edit issues)       evaluate, assign, status, evidence, verify,
 *                            acknowledge risk
 *   create tasks (Create issues + Link issues)  mitigation tasks
 *   administer (Administer projects)  waive, update policy
 *
 * Confidentiality: obligation text is produced from the evaluating user's
 * view of Jira and Confluence. Before any obligation is returned, the
 * Jira issues and Confluence pages it references are checked as the
 * viewing user; obligations or evidence referring to something the viewer
 * cannot access are redacted. If access cannot be checked, they are
 * redacted too (fail closed).
 */

import { randomUUID, createHash } from 'node:crypto';

import {
  STATUS,
  OPEN_STATUSES,
  RULE_DEFINITIONS,
  RULE_KEYS,
  SEVERITIES,
  EVIDENCE_TYPES,
  EVIDENCE_STATUS,
  SUBMITTABLE_EVIDENCE_TYPES,
  ACKNOWLEDGEMENT_TYPES,
  LIMITS,
  GOVERNANCE_SCHEMA_VERSION,
  severitySortKey
} from '../config/governance.config.js';

import {
  normalizePolicy,
  validatePolicyUpdate,
  policyFingerprint
} from './policy.service.js';

import {
  evaluatePolicies
} from './policy-engine.service.js';

import {
  reconcileObligations
} from './reconcile.service.js';

import {
  canTransition,
  evidenceCoverage,
  pendingEvidence,
  recordActivity,
  settleStatus,
  isIndependent,
  availableActions
} from './lifecycle.service.js';

import {
  isValidObligationId
} from './obligation.service.js';

import {
  summarizeObligations,
  buildGovernanceResult
} from './governance-result.service.js';

import {
  GovernanceConflictError
} from '../repositories/governance.repository.js';


const ISSUE_KEY_PATTERN = /\b[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}\b/g;

const STRICT_ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const PAGE_ID_PATTERN = /^[1-9][0-9]{0,19}$/;

const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

const MAX_SAVE_ATTEMPTS = 3;


export class GovernanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GovernanceError';
    this.code = code;
  }
}


function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function clip(value, max = LIMITS.MAX_TEXT) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function requirePermission(condition, message = 'You do not have permission to perform this action.') {
  if (!condition) throw new GovernanceError('FORBIDDEN', message);
}

function requireConfirmation(payload) {
  if (payload?.confirm !== true) {
    throw new GovernanceError('CONFIRMATION_REQUIRED', 'Confirm this action before it is performed.');
  }
}

function findObligation(state, obligationId) {
  if (!isValidObligationId(obligationId)) {
    throw new GovernanceError('INVALID_OBLIGATION_ID', 'The obligation identifier is invalid.');
  }

  const obligation = state.obligations.find(item => item.id === obligationId);

  if (!obligation) {
    throw new GovernanceError('OBLIGATION_NOT_FOUND', 'The obligation was not found for this issue.');
  }

  return obligation;
}

function requireOpen(obligation) {
  if (!OPEN_STATUSES.has(obligation.status)) {
    throw new GovernanceError(
      'INVALID_TRANSITION',
      `This obligation is ${obligation.status.toLowerCase().replace('_', ' ')} and can no longer be changed.`
    );
  }
}


// ---------------------------------------------------------------------
// Access checks and redaction
// ---------------------------------------------------------------------

// Structured references such as "issue:PAY-1", "m1:prerequisite:PAY-1",
// "evidence:jira-issue:PAY-1" or "M2:evidence:issue:PAY-1".
const ISSUE_IN_REFERENCE = /(?:^|:)([A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14})$/;

// "document:confluence:123", "evidence:confluence-document:123",
// "M2:evidence:document:123".
const PAGE_IN_REFERENCE = /(?:document:confluence|confluence-document|evidence:document):([1-9][0-9]{0,19})$/;

/**
 * Issues and pages an obligation refers to.
 *
 * Issue keys are taken from the obligation's structured references
 * (sources, evidence, graph entities and facts). Keys that only appear in
 * its text are included when they belong to a project already referenced,
 * so text such as "UTF-8" or "SHA-256" is not mistaken for an issue.
 */
function obligationReferences(obligation, rootProjectKey = null) {
  const issueKeys = new Set();
  const pageIds = new Set();

  const addKey = value => {
    if (typeof value === 'string' && STRICT_ISSUE_KEY.test(value)) issueKeys.add(value);
  };

  for (const reference of [
    ...(obligation.sourceFindingIds || []),
    ...(obligation.evidenceRefs || []),
    ...(obligation.entityIds || [])
  ]) {
    const text = String(reference);

    const issue = text.match(ISSUE_IN_REFERENCE);
    if (issue) addKey(issue[1]);

    const page = text.match(PAGE_IN_REFERENCE);
    if (page) pageIds.add(page[1]);
  }

  const facts = obligation.facts || {};

  addKey(facts.dependencyKey);

  for (const list of [facts.path, facts.historicalRecordKeys, facts.coverageWorkItems]) {
    (Array.isArray(list) ? list : []).forEach(addKey);
  }

  if (facts.documentId) pageIds.add(String(facts.documentId));

  // Keys mentioned in the text, limited to projects already referenced.
  const projects = new Set([...issueKeys].map(key => key.split('-')[0]));
  if (rootProjectKey) projects.add(rootProjectKey);

  for (const text of [obligation.title, obligation.description, obligation.recommendation]) {
    for (const match of String(text || '').matchAll(ISSUE_KEY_PATTERN)) {
      if (projects.has(match[0].split('-')[0])) issueKeys.add(match[0]);
    }
  }

  return { issueKeys, pageIds };
}

/** Issue or page an evidence record points at. */
function evidenceReference(evidence) {
  if (evidence.type === EVIDENCE_TYPES.JIRA_ISSUE || evidence.type === EVIDENCE_TYPES.JIRA_ISSUE_STATUS) {
    return { issueKey: evidence.sourceReference };
  }

  if (evidence.type === EVIDENCE_TYPES.CONFLUENCE_PAGE) {
    return { pageId: String(evidence.sourceReference) };
  }

  return {};
}


export function createGovernanceService({
  repository,
  jira,
  clock = () => new Date().toISOString(),
  idGenerator = randomUUID,
  logger = console
}) {

  if (!repository || !jira) {
    throw new Error('Governance service requires a repository and a Jira adapter.');
  }


  // -------------------------------------------------------------------
  // Policy
  // -------------------------------------------------------------------

  async function loadPolicy(projectId) {
    let stored = null;
    let readFailed = false;

    try {
      stored = await repository.getPolicy(projectId);
    } catch (error) {
      readFailed = true;
      logger.warn?.('[ChangeLens M3] Stored policy unreadable; defaults used.', error?.message);
    }

    const normalized = normalizePolicy(stored?.policy ?? null);

    return {
      ...normalized,
      readFailed,
      version: stored?.version ?? 0,
      updatedAt: stored?.updatedAt ?? null,
      updatedBy: stored?.updatedBy ?? null,
      fingerprint: policyFingerprint(normalized.policy)
    };
  }


  // -------------------------------------------------------------------
  // Access checking (as the viewing user)
  // -------------------------------------------------------------------

  /**
   * Checks every issue and page referenced by the obligations as the
   * viewing user. Returns predicates; anything that could not be checked
   * counts as inaccessible.
   */
  async function accessFor(obligations, ctx) {
    const issueKeys = new Set();
    const pageIds = new Set();

    for (const obligation of obligations) {
      const refs = obligationReferences(obligation, ctx.issue.projectKey);

      refs.issueKeys.forEach(key => issueKeys.add(key));
      refs.pageIds.forEach(id => pageIds.add(id));
      if (obligation.mitigationTask?.issueKey) issueKeys.add(obligation.mitigationTask.issueKey);

      for (const evidence of obligation.evidence || []) {
        const ref = evidenceReference(evidence);

        if (ref.issueKey) issueKeys.add(ref.issueKey);
        if (ref.pageId) pageIds.add(ref.pageId);
      }
    }

    issueKeys.delete(ctx.issue.key);

    const issueResult = issueKeys.size > 0
      ? await jira.fetchIssues([...issueKeys])
      : { issues: new Map(), failed: false };

    const pageResult = pageIds.size > 0
      ? await jira.fetchPages([...pageIds])
      : { pages: new Map() };

    const accessibleIssues = issueResult.failed ? new Set() : new Set(issueResult.issues.keys());
    accessibleIssues.add(ctx.issue.key);

    const accessiblePages = new Set(pageResult.pages.keys());

    return {
      checkFailed: Boolean(issueResult.failed) || (pageResult.failed || []).length > 0,
      issue: key => accessibleIssues.has(key),
      page: id => accessiblePages.has(String(id)),
      obligation(obligation) {
        const refs = obligationReferences(obligation, ctx.issue.projectKey);
        return [...refs.issueKeys].every(key => accessibleIssues.has(key)) &&
          [...refs.pageIds].every(id => accessiblePages.has(id));
      },
      evidence(evidence) {
        const ref = evidenceReference(evidence);
        if (ref.issueKey) return accessibleIssues.has(ref.issueKey);
        if (ref.pageId) return accessiblePages.has(ref.pageId);
        return true;
      }
    };
  }


  // -------------------------------------------------------------------
  // Presentation
  // -------------------------------------------------------------------

  function actionsFor(obligation, ctx, policy, accessible) {
    if (!accessible) {
      return Object.fromEntries(
        Object.keys(availableActions(obligation, {}, {})).map(key => [key, false])
      );
    }

    return availableActions(obligation, ctx.permissions, {
      requireIndependentVerification: policy.requireIndependentVerification,
      actorAccountId: ctx.accountId,
      changeAssigneeId: ctx.issue.assigneeAccountId,
      waivableSeverities: policy.waivableSeverities
    });
  }

  function evidenceCounts(obligation) {
    const counts = { verified: 0, submitted: 0, rejected: 0, unknown: 0, notSatisfied: 0 };

    for (const item of obligation.evidence || []) {
      if (item.verificationStatus === EVIDENCE_STATUS.VERIFIED) counts.verified += 1;
      else if (item.verificationStatus === EVIDENCE_STATUS.SUBMITTED) counts.submitted += 1;
      else if (item.verificationStatus === EVIDENCE_STATUS.REJECTED) counts.rejected += 1;
      else if (item.verificationStatus === EVIDENCE_STATUS.NOT_SATISFIED) counts.notSatisfied += 1;
      else counts.unknown += 1;
    }

    return counts;
  }

  function presentListItem(obligation, ctx, policy, access) {
    const accessible = access.obligation(obligation);

    const base = {
      id: obligation.id,
      ruleKey: obligation.ruleKey,
      ruleName: RULE_DEFINITIONS[obligation.ruleKey]?.name || obligation.ruleKey,
      category: obligation.category,
      severity: obligation.severity,
      status: obligation.status,
      statusReason: obligation.statusReason,
      basis: obligation.basis,
      sourceModule: obligation.sourceModule,
      owner: obligation.owner,
      evidenceCounts: evidenceCounts(obligation),
      missingEvidence: evidenceCoverage(obligation).missing,
      detection: obligation.detection,
      waived: obligation.status === STATUS.WAIVED,
      mitigationTask: obligation.mitigationTask
        ? {
            issueKey: obligation.mitigationTask.issueKey,
            issueUrl: obligation.mitigationTask.issueUrl,
            linkStatus: obligation.mitigationTask.linkStatus
          }
        : null,
      createdAt: obligation.createdAt,
      updatedAt: obligation.updatedAt,
      availableActions: actionsFor(obligation, ctx, policy, accessible)
    };

    if (!accessible) {
      return {
        ...base,
        restricted: true,
        title: 'Restricted obligation',
        description: access.checkFailed
          ? 'Access to the sources of this obligation could not be verified, so its details are hidden.'
          : 'You cannot access one or more sources of this obligation, so its details are hidden.',
        requiredEvidenceSummary: [],
        sourceFindingIds: []
      };
    }

    return {
      ...base,
      restricted: false,
      title: obligation.title,
      description: obligation.description,
      requiredEvidenceSummary: (obligation.requiredEvidence || []).map(item => item.description),
      sourceFindingIds: obligation.sourceFindingIds || []
    };
  }

  function presentEvidence(evidence, access) {
    const accessible = access.evidence(evidence);

    return {
      id: evidence.id,
      type: evidence.type,
      verificationStatus: evidence.verificationStatus,
      submittedBy: evidence.submittedBy,
      submittedAt: evidence.submittedAt,
      verifiedBy: evidence.verifiedBy,
      verifiedAt: evidence.verifiedAt,
      lastCheckedAt: evidence.lastCheckedAt,
      accessCheck: evidence.accessCheck,
      restricted: !accessible,
      sourceReference: accessible ? evidence.sourceReference : null,
      sourceUrl: accessible ? evidence.sourceUrl ?? null : null,
      description: accessible ? evidence.description : 'Restricted evidence: you cannot access its source.',
      note: accessible ? evidence.note ?? null : null,
      decisionNote: accessible ? evidence.decisionNote ?? null : null
    };
  }

  function presentDetail(obligation, ctx, policy, access) {
    const item = presentListItem(obligation, ctx, policy, access);

    if (item.restricted) {
      return {
        ...item,
        recommendation: null,
        completionCriteria: [],
        requiredEvidence: [],
        facts: {},
        evidenceRefs: [],
        entityIds: [],
        evidence: [],
        acknowledgements: [],
        waiver: obligation.waiver
          ? { authorizedBy: obligation.waiver.authorizedBy, timestamp: obligation.waiver.timestamp }
          : null,
        activity: []
      };
    }

    return {
      ...item,
      recommendation: obligation.recommendation,
      completionCriteria: obligation.completionCriteria || [],
      requiredEvidence: obligation.requiredEvidence || [],
      evidenceCoverage: evidenceCoverage(obligation),
      facts: obligation.facts || {},
      evidenceRefs: obligation.evidenceRefs || [],
      entityIds: obligation.entityIds || [],
      evidence: (obligation.evidence || []).map(evidence => presentEvidence(evidence, access)),
      acknowledgements: obligation.acknowledgements || [],
      waiver: obligation.waiver,
      mitigationTask: obligation.mitigationTask,
      verifiedAt: obligation.verifiedAt,
      verifiedBy: obligation.verifiedBy,
      resolvedAt: obligation.resolvedAt,
      activity: [...(obligation.activity || [])].reverse()
    };
  }

  function presentPolicy(policyInfo) {
    return {
      source: policyInfo.source,
      version: policyInfo.version,
      updatedAt: policyInfo.updatedAt,
      updatedBy: policyInfo.updatedBy,
      issues: policyInfo.issues,
      settings: policyInfo.policy
    };
  }

  function permissionsView(ctx) {
    return {
      canView: ctx.permissions.canBrowse === true,
      canEdit: ctx.permissions.canEdit === true,
      canCreateTasks: ctx.permissions.canCreateTasks === true,
      canAdminister: ctx.permissions.canAdminister === true
    };
  }

  function sortObligations(obligations) {
    return [...obligations].sort((a, b) =>
      Number(OPEN_STATUSES.has(b.status)) - Number(OPEN_STATUSES.has(a.status)) ||
      severitySortKey(b.severity) - severitySortKey(a.severity) ||
      a.id.localeCompare(b.id)
    );
  }

  async function overviewFor(ctx, state, policyInfo, extra = {}) {
    if (!state) {
      return {
        evaluated: false,
        issueKey: ctx.issue.key,
        summary: summarizeObligations([]),
        obligations: [],
        lastEvaluation: null,
        permissions: permissionsView(ctx),
        viewerAccountId: ctx.accountId,
        policy: presentPolicy(policyInfo),
        people: [],
        ...extra
      };
    }

    const access = await accessFor(state.obligations, ctx);
    const ordered = sortObligations(state.obligations);

    return {
      evaluated: true,
      issueKey: ctx.issue.key,
      revision: state.revision,
      summary: summarizeObligations(state.obligations),
      obligations: ordered.map(obligation => presentListItem(obligation, ctx, policyInfo.policy, access)),
      lastEvaluation: state.lastEvaluation
        ? {
            evaluatedAt: state.lastEvaluation.evaluatedAt,
            evaluatedBy: state.lastEvaluation.evaluatedBy,
            snapshotId: state.lastEvaluation.snapshotId,
            upstream: state.lastEvaluation.upstream,
            limitations: state.lastEvaluation.limitations,
            rules: state.lastEvaluation.rules,
            policySource: state.lastEvaluation.policySource,
            policyVersion: state.lastEvaluation.policyVersion,
            policyChangedSinceEvaluation:
              state.lastEvaluation.policyFingerprint !== policyInfo.fingerprint
          }
        : null,
      accessCheckFailed: access.checkFailed,
      permissions: permissionsView(ctx),
      viewerAccountId: ctx.accountId,
      policy: presentPolicy(policyInfo),
      people: state.lastEvaluation?.people || [],
      ...extra
    };
  }


  // -------------------------------------------------------------------
  // Persistence with optimistic concurrency
  // -------------------------------------------------------------------

  /**
   * Loads the state, applies `change` (which mutates the copy and may
   * return a value) and saves it. Retries on concurrent modification.
   */
  async function mutate(ctx, change) {
    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
      const current = await repository.getState(ctx.issue.id);

      if (!current) {
        throw new GovernanceError('NOT_EVALUATED', 'Governance has not been evaluated for this issue yet.');
      }

      const draft = clone(current);
      const value = await change(draft);

      draft.updatedAt = clock();

      try {
        const saved = await repository.saveState(draft);
        return { state: saved, value };
      } catch (error) {
        if (error instanceof GovernanceConflictError && attempt < MAX_SAVE_ATTEMPTS) continue;
        if (error instanceof GovernanceConflictError) {
          throw new GovernanceError('CONFLICT', 'Governance was changed by someone else. Reload and try again.');
        }
        throw error;
      }
    }

    throw new GovernanceError('CONFLICT', 'Governance was changed by someone else. Reload and try again.');
  }


  // -------------------------------------------------------------------
  // Read operations
  // -------------------------------------------------------------------

  async function getOverview(ctx) {
    requirePermission(ctx.permissions.canBrowse, 'You cannot view this issue.');

    const [state, policyInfo] = await Promise.all([
      repository.getState(ctx.issue.id),
      loadPolicy(ctx.issue.projectId)
    ]);

    return overviewFor(ctx, state, policyInfo);
  }


  const FILTERS = {
    severity: value => SEVERITIES.includes(value),
    status: value => Object.values(STATUS).includes(value),
    category: value => Object.values(RULE_DEFINITIONS).some(item => item.category === value),
    rule: value => RULE_KEYS.includes(value),
    owner: value => value === 'unassigned' || value === 'me' || ACCOUNT_ID_PATTERN.test(value)
  };

  async function getObligations(ctx, filters = {}) {
    const overview = await getOverview(ctx);

    for (const [name, value] of Object.entries(filters || {})) {
      if (value === undefined || value === null || value === '') continue;

      if (!FILTERS[name] || typeof value !== 'string' || !FILTERS[name](value)) {
        throw new GovernanceError('INVALID_FILTER', `The ${name} filter is invalid.`);
      }
    }

    const matches = item =>
      (!filters?.severity || item.severity === filters.severity) &&
      (!filters?.status || item.status === filters.status) &&
      (!filters?.category || item.category === filters.category) &&
      (!filters?.rule || item.ruleKey === filters.rule) &&
      (!filters?.owner ||
        (filters.owner === 'unassigned' && !item.owner?.accountId) ||
        (filters.owner === 'me' && item.owner?.accountId === ctx.accountId) ||
        item.owner?.accountId === filters.owner);

    return {
      ...overview,
      obligations: overview.obligations.filter(matches)
    };
  }


  async function getObligation(ctx, { obligationId }) {
    requirePermission(ctx.permissions.canBrowse, 'You cannot view this issue.');

    const [state, policyInfo] = await Promise.all([
      repository.getState(ctx.issue.id),
      loadPolicy(ctx.issue.projectId)
    ]);

    if (!state) {
      throw new GovernanceError('NOT_EVALUATED', 'Governance has not been evaluated for this issue yet.');
    }

    const obligation = findObligation(state, obligationId);
    const access = await accessFor([obligation], ctx);

    return {
      obligation: presentDetail(obligation, ctx, policyInfo.policy, access),
      permissions: permissionsView(ctx),
      viewerAccountId: ctx.accountId,
      revision: state.revision
    };
  }


  // -------------------------------------------------------------------
  // Evaluation and refresh
  // -------------------------------------------------------------------

  function peopleFrom(snapshot, m1, requirements) {
    const people = new Map();

    const add = (person, role) => {
      if (!person?.accountId || people.size >= 50) return;

      const existing = people.get(person.accountId);

      people.set(person.accountId, {
        accountId: person.accountId,
        displayName: person.displayName ?? existing?.displayName ?? null,
        roles: [...new Set([...(existing?.roles || []), role])]
      });
    };

    add(snapshot?.context?.jira?.people?.assignee, 'change-assignee');
    add(snapshot?.context?.jira?.people?.reporter, 'change-reporter');

    for (const person of m1?.data?.stakeholders || []) add(person, 'impacted-work-assignee');

    for (const requirement of requirements) {
      for (const reviewer of requirement.facts?.suggestedReviewers || []) add(reviewer, 'suggested-reviewer');
    }

    return [...people.values()];
  }


  /**
   * Runs the policy engine against fresh upstream results and merges the
   * outcome into the stored state.
   *
   * @param {object} upstream { snapshot, snapshotId, m1, m2 }
   */
  async function evaluate(ctx, upstream) {
    requirePermission(ctx.permissions.canEdit, 'You need permission to edit this issue to evaluate governance.');

    const { snapshot, snapshotId, m1, m2 } = upstream;

    if (String(snapshot?.context?.jira?.issue?.id) !== ctx.issue.id) {
      throw new GovernanceError('CONTEXT_IDENTITY_MISMATCH', 'The context snapshot does not belong to this issue.');
    }

    const policyInfo = await loadPolicy(ctx.issue.projectId);

    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
      const now = clock();

      const current = await repository.getState(ctx.issue.id);

      const evaluation = evaluatePolicies({ snapshot, m1, m2, policy: policyInfo.policy, now });

      const { obligations, changes, limitations } = reconcileObligations(
        current?.obligations || [],
        evaluation,
        { now, actor: ctx.accountId }
      );

      const draft = {
        schemaVersion: GOVERNANCE_SCHEMA_VERSION,
        issueId: ctx.issue.id,
        issueKey: ctx.issue.key,
        projectId: ctx.issue.projectId,
        revision: current?.revision || 0,
        createdAt: current?.createdAt || now,
        updatedAt: now,
        obligations,
        lastEvaluation: {
          evaluatedAt: now,
          evaluatedBy: ctx.accountId,
          snapshotId,
          policySource: policyInfo.source,
          policyVersion: policyInfo.version,
          policyFingerprint: policyInfo.fingerprint,
          upstream: {
            M1: m1?.status || 'unavailable',
            M2: m2?.status || 'unavailable'
          },
          limitations: [...evaluation.limitations, ...limitations],
          rules: evaluation.rules,
          changes: Object.fromEntries(Object.entries(changes).map(([key, ids]) => [key, ids.length])),
          people: peopleFrom(snapshot, m1, evaluation.requirements)
        }
      };

      try {
        const saved = await repository.saveState(draft);

        return overviewFor(ctx, saved, policyInfo, { changes: draft.lastEvaluation.changes });
      } catch (error) {
        if (error instanceof GovernanceConflictError && attempt < MAX_SAVE_ATTEMPTS) continue;
        if (error instanceof GovernanceConflictError) {
          throw new GovernanceError('CONFLICT', 'Governance was changed by someone else. Try again.');
        }
        throw error;
      }
    }

    throw new GovernanceError('CONFLICT', 'Governance was changed by someone else. Try again.');
  }


  /**
   * M3 module result from the stored state (for M4 and other consumers).
   */
  async function moduleResult(ctx, snapshotId) {
    const state = await repository.getState(ctx.issue.id);

    if (!state) return null;

    // Only obligations the requesting user can access are passed on, since
    // downstream results (M4) are shown to that user.
    const access = await accessFor(state.obligations, ctx);
    const visible = state.obligations.filter(obligation => access.obligation(obligation));
    const hidden = state.obligations.length - visible.length;

    const limitations = [...(state.lastEvaluation?.limitations || [])];

    if (hidden > 0) {
      limitations.push({
        id: 'm3:limitation:restricted-obligations',
        source: 'M3',
        code: 'RESTRICTED_OBLIGATIONS',
        message: `${hidden} governance obligation(s) refer to sources you cannot access and are not included.`,
        affects: ['all']
      });
    }

    return buildGovernanceResult({
      snapshotId,
      obligations: visible,
      limitations,
      rules: state.lastEvaluation?.rules || {},
      metadata: {
        stateful: true,
        evaluatedAt: state.lastEvaluation?.evaluatedAt || null,
        evaluatedSnapshotId: state.lastEvaluation?.snapshotId || null,
        revision: state.revision
      }
    });
  }


  /**
   * Read-only governance evaluation for analysis consumers. Reconcile on
   * copies of saved obligations, never write state or authorize a waiver.
   */
  async function previewModuleResult(ctx, upstream) {
    requirePermission(ctx.permissions.canBrowse, 'You cannot view this issue.');
    const { snapshot, snapshotId, m1, m2 } = upstream;
    if (String(snapshot?.context?.jira?.issue?.id) !== String(ctx.issue.id)) {
      throw new GovernanceError('CONTEXT_IDENTITY_MISMATCH', 'The context snapshot does not belong to this issue.');
    }

    const [state, policyInfo] = await Promise.all([
      repository.getState(ctx.issue.id),
      loadPolicy(ctx.issue.projectId)
    ]);
    const now = clock();
    const evaluation = evaluatePolicies({ snapshot, m1, m2, policy: policyInfo.policy, now });
    const reconciled = reconcileObligations(state?.obligations || [], evaluation, {
      now, actor: ctx.accountId
    });
    const access = await accessFor(reconciled.obligations, ctx);
    const limitations = [...evaluation.limitations, ...reconciled.limitations];
    const visible = [];
    let hidden = 0;
    let restrictedEvidence = 0;
    for (const obligation of reconciled.obligations) {
      if (!access.obligation(obligation)) {
        hidden++;
        continue;
      }
      const evidence = (obligation.evidence || []).filter(item => access.evidence(item));
      const missing = evidence.length !== (obligation.evidence || []).length;
      if (missing) restrictedEvidence++;
      // Do not present a proof the caller cannot read as verified.
      visible.push({
        ...obligation,
        evidence,
        status: missing && obligation.status === STATUS.VERIFIED
          ? STATUS.PENDING_VERIFICATION : obligation.status,
        verifiedAt: missing ? null : obligation.verifiedAt,
        mitigationTask: obligation.mitigationTask?.issueKey &&
          !access.issue(obligation.mitigationTask.issueKey) ? null : obligation.mitigationTask
      });
    }
    if (hidden || restrictedEvidence || access.checkFailed) {
      limitations.push({
        id: 'm3:limitation:preview-access',
        source: 'M3', code: 'RESTRICTED_GOVERNANCE_EVIDENCE',
        message: 'Some governance obligations or supporting evidence could not be accessed; the assessment is incomplete.',
        affects: ['all']
      });
    }
    if (policyInfo.issues?.length || policyInfo.readFailed) {
      limitations.push({
        id: 'm3:limitation:preview-policy',
        source: 'M3', code: 'POLICY_FALLBACK',
        message: 'The project governance policy could not be fully verified; defaults may apply.',
        affects: ['all']
      });
    }
    return buildGovernanceResult({
      snapshotId, obligations: visible, limitations, rules: evaluation.rules,
      metadata: {
        stateful: Boolean(state), preview: true, evaluatedAt: now,
        evaluatedSnapshotId: snapshotId,
        savedEvaluationAt: state?.lastEvaluation?.evaluatedAt || null,
        policySource: policyInfo.source,
        policyVersion: policyInfo.version
      }
    });
  }


  // -------------------------------------------------------------------
  // Lifecycle operations
  // -------------------------------------------------------------------

  async function respondWithDetail(ctx, state, obligationId) {
    const policyInfo = await loadPolicy(ctx.issue.projectId);
    const obligation = state.obligations.find(item => item.id === obligationId);
    const access = await accessFor([obligation], ctx);

    return {
      obligation: presentDetail(obligation, ctx, policyInfo.policy, access),
      summary: summarizeObligations(state.obligations),
      revision: state.revision
    };
  }

  /** The obligation must be visible to the acting user. */
  async function requireAccessible(ctx, obligation) {
    const access = await accessFor([obligation], ctx);

    if (!access.obligation(obligation)) {
      throw new GovernanceError('FORBIDDEN', 'You cannot access the sources of this obligation.');
    }
  }


  async function assignOwner(ctx, payload) {
    requirePermission(ctx.permissions.canEdit);

    const accountId = payload?.accountId ?? null;

    if (accountId !== null && (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId))) {
      throw new GovernanceError('INVALID_OWNER', 'The owner account is invalid.');
    }

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      requireOpen(obligation);
      await requireAccessible(ctx, obligation);

      const now = clock();

      if (accountId === null) {
        obligation.owner = {
          accountId: null,
          displayName: null,
          team: obligation.owner?.team ?? null,
          assignmentStatus: 'unassigned',
          source: null,
          assignedAt: now,
          assignedBy: ctx.accountId
        };

        recordActivity(obligation, { at: now, actor: ctx.accountId, action: 'owner-removed', detail: 'Owner removed.' });
        return;
      }

      // Owners can only be people known from Jira context (the change,
      // impacted work, suggested reviewers) or the acting user. Arbitrary
      // account IDs are rejected so no owner is invented.
      const candidate = (draft.lastEvaluation?.people || []).find(person => person.accountId === accountId);

      if (!candidate && accountId !== ctx.accountId) {
        throw new GovernanceError(
          'INVALID_OWNER',
          'The owner must be a person involved in this change or yourself.'
        );
      }

      obligation.owner = {
        accountId,
        displayName: candidate?.displayName ?? (accountId === ctx.accountId ? ctx.displayName ?? null : null),
        team: obligation.owner?.team ?? null,
        assignmentStatus: 'assigned',
        source: 'manual',
        assignedAt: now,
        assignedBy: ctx.accountId
      };

      recordActivity(obligation, {
        at: now,
        actor: ctx.accountId,
        action: 'owner-assigned',
        detail: `Owner assigned: ${candidate?.displayName || accountId}.`
      });
    });

    return respondWithDetail(ctx, state, payload.obligationId);
  }


  async function updateStatus(ctx, payload) {
    requirePermission(ctx.permissions.canEdit);

    const target = payload?.status;

    if (!Object.values(STATUS).includes(target)) {
      throw new GovernanceError('INVALID_STATUS', 'The requested status is invalid.');
    }

    if (target === STATUS.VERIFIED) {
      throw new GovernanceError('INVALID_TRANSITION', 'Obligations are verified through evidence verification, not set directly.');
    }

    if (target === STATUS.WAIVED) {
      throw new GovernanceError('INVALID_TRANSITION', 'Obligations are waived through an authorised waiver.');
    }

    const reason = clip(payload?.reason, LIMITS.MAX_REASON);

    if (target === STATUS.BLOCKED && !reason) {
      throw new GovernanceError('REASON_REQUIRED', 'Explain what is blocking this obligation.');
    }

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      await requireAccessible(ctx, obligation);

      if (!canTransition(obligation.status, target)) {
        throw new GovernanceError(
          'INVALID_TRANSITION',
          `An obligation cannot move from ${obligation.status} to ${target}.`
        );
      }

      if (target === STATUS.PENDING_VERIFICATION && pendingEvidence(obligation).length === 0) {
        throw new GovernanceError('EVIDENCE_REQUIRED', 'Submit evidence before requesting verification.');
      }

      const now = clock();
      const from = obligation.status;

      obligation.status = target;
      obligation.statusReason = reason;

      recordActivity(obligation, {
        at: now,
        actor: ctx.accountId,
        action: 'status-changed',
        detail: `${from} → ${target}${reason ? `: ${reason}` : ''}`
      });
    });

    return respondWithDetail(ctx, state, payload.obligationId);
  }


  /**
   * Validates and access-checks submitted evidence as the submitting user.
   */
  async function checkSubmittedEvidence(type, reference) {
    if (type === EVIDENCE_TYPES.JIRA_ISSUE) {
      const key = String(reference || '').trim().toUpperCase();

      if (!STRICT_ISSUE_KEY.test(key)) {
        throw new GovernanceError('INVALID_EVIDENCE', 'Enter a valid Jira issue key, such as QA-12.');
      }

      const result = await jira.fetchIssues([key]);

      if (result.failed) {
        throw new GovernanceError('EVIDENCE_UNVERIFIABLE', 'Jira could not be checked. Try again later.');
      }

      const issue = result.issues.get(key);

      if (!issue) {
        throw new GovernanceError('EVIDENCE_INACCESSIBLE', 'That issue does not exist or you cannot access it.');
      }

      return {
        sourceReference: key,
        sourceUrl: `/browse/${key}`,
        accessCheck: 'accessible',
        sourceStatus: { status: issue.status, statusCategory: issue.statusCategory }
      };
    }

    if (type === EVIDENCE_TYPES.CONFLUENCE_PAGE) {
      const id = String(reference || '').trim();

      if (!PAGE_ID_PATTERN.test(id)) {
        throw new GovernanceError('INVALID_EVIDENCE', 'Enter the numeric Confluence page ID.');
      }

      const result = await jira.fetchPages([id]);

      if (result.failed.includes(id)) {
        throw new GovernanceError('EVIDENCE_UNVERIFIABLE', 'Confluence could not be checked. Try again later.');
      }

      const page = result.pages.get(id);

      if (!page) {
        throw new GovernanceError('EVIDENCE_INACCESSIBLE', 'That page does not exist or you cannot access it.');
      }

      return {
        sourceReference: id,
        sourceUrl: `/wiki/pages/viewpage.action?pageId=${id}`,
        accessCheck: 'accessible',
        sourceStatus: { version: page.version, updatedAt: page.updatedAt }
      };
    }

    // Test execution or other: an https link or a short reference.
    const value = clip(reference, LIMITS.MAX_REFERENCE);

    if (!value) {
      throw new GovernanceError('INVALID_EVIDENCE', 'Enter a reference for the evidence.');
    }

    let sourceUrl = null;

    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      let parsed;

      try {
        parsed = new URL(value);
      } catch {
        throw new GovernanceError('INVALID_EVIDENCE', 'The evidence link is not a valid URL.');
      }

      if (parsed.protocol !== 'https:') {
        throw new GovernanceError('INVALID_EVIDENCE', 'Evidence links must use https.');
      }

      sourceUrl = parsed.toString();
    }

    return {
      sourceReference: value,
      sourceUrl,
      // External sources cannot be checked by ChangeLens.
      accessCheck: 'not-checked'
    };
  }


  async function submitEvidence(ctx, payload) {
    requirePermission(ctx.permissions.canEdit);

    const type = payload?.type;

    if (!SUBMITTABLE_EVIDENCE_TYPES.has(type)) {
      throw new GovernanceError('INVALID_EVIDENCE', 'This evidence type cannot be submitted.');
    }

    const description = clip(payload?.description, LIMITS.MAX_TEXT);

    if (!description) {
      throw new GovernanceError('INVALID_EVIDENCE', 'Describe what the evidence shows.');
    }

    // Check the source before touching stored state.
    const checked = await checkSubmittedEvidence(type, payload?.reference);

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      requireOpen(obligation);
      await requireAccessible(ctx, obligation);

      const accepted = (obligation.requiredEvidence || []).some(item => item.acceptedTypes.includes(type));

      if (!accepted) {
        throw new GovernanceError('INVALID_EVIDENCE', 'This evidence type does not satisfy this obligation.');
      }

      if ((obligation.evidence || []).length >= LIMITS.MAX_EVIDENCE_PER_OBLIGATION) {
        throw new GovernanceError('LIMIT_REACHED', 'This obligation has reached its evidence limit.');
      }

      if ((obligation.evidence || []).some(item =>
        item.type === type &&
        item.sourceReference === checked.sourceReference &&
        item.verificationStatus === EVIDENCE_STATUS.SUBMITTED
      )) {
        throw new GovernanceError('DUPLICATE_EVIDENCE', 'This evidence is already waiting for verification.');
      }

      const now = clock();

      obligation.evidence.push({
        id: `ev-${idGenerator()}`,
        type,
        sourceReference: checked.sourceReference,
        sourceUrl: checked.sourceUrl,
        description,
        verificationStatus: EVIDENCE_STATUS.SUBMITTED,
        submittedBy: ctx.accountId,
        submittedAt: now,
        verifiedBy: null,
        verifiedAt: null,
        checkedBy: ctx.accountId,
        lastCheckedAt: now,
        accessCheck: checked.accessCheck,
        sourceStatus: checked.sourceStatus || null
      });

      recordActivity(obligation, {
        at: now,
        actor: ctx.accountId,
        action: 'evidence-submitted',
        detail: `Evidence submitted (${type}).`
      });
    });

    return respondWithDetail(ctx, state, payload.obligationId);
  }


  async function verifyEvidence(ctx, payload) {
    requirePermission(ctx.permissions.canEdit);
    requireConfirmation(payload);

    const decision = payload?.decision;

    if (decision !== 'accept' && decision !== 'reject') {
      throw new GovernanceError('INVALID_DECISION', 'Choose to accept or reject the evidence.');
    }

    const note = clip(payload?.note, LIMITS.MAX_REASON);

    if (decision === 'reject' && !note) {
      throw new GovernanceError('REASON_REQUIRED', 'Explain why the evidence is rejected.');
    }

    const policyInfo = await loadPolicy(ctx.issue.projectId);

    let outcome = null;

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      requireOpen(obligation);
      await requireAccessible(ctx, obligation);

      const evidence = (obligation.evidence || []).find(item => item.id === payload?.evidenceId);

      if (!evidence) {
        throw new GovernanceError('EVIDENCE_NOT_FOUND', 'The evidence was not found on this obligation.');
      }

      if (evidence.verificationStatus !== EVIDENCE_STATUS.SUBMITTED) {
        throw new GovernanceError('INVALID_TRANSITION', 'Only evidence waiting for verification can be verified.');
      }

      if (
        policyInfo.policy.requireIndependentVerification &&
        !isIndependent(ctx.accountId, {
          submittedBy: evidence.submittedBy,
          obligation,
          changeAssigneeId: ctx.issue.assigneeAccountId
        })
      ) {
        throw new GovernanceError(
          'INDEPENDENT_VERIFIER_REQUIRED',
          'Evidence must be verified by someone other than its submitter, the obligation owner or the change assignee.'
        );
      }

      const now = clock();

      evidence.lastCheckedAt = now;
      evidence.checkedBy = ctx.accountId;

      if (decision === 'reject') {
        evidence.verificationStatus = EVIDENCE_STATUS.REJECTED;
        evidence.verifiedBy = ctx.accountId;
        evidence.verifiedAt = now;
        evidence.decisionNote = note;
        outcome = 'rejected';

        recordActivity(obligation, { at: now, actor: ctx.accountId, action: 'evidence-rejected', detail: note });
        settleStatus(obligation, { actor: ctx.accountId, now });
        return;
      }

      // Re-check the source as the verifying user.
      if (evidence.type === EVIDENCE_TYPES.JIRA_ISSUE) {
        const result = await jira.fetchIssues([evidence.sourceReference]);
        const issue = result.issues.get(evidence.sourceReference);

        if (result.failed) {
          evidence.verificationStatus = EVIDENCE_STATUS.UNKNOWN;
          evidence.accessCheck = 'check-failed';
          outcome = 'unknown';
        } else if (!issue) {
          evidence.verificationStatus = EVIDENCE_STATUS.INACCESSIBLE;
          evidence.accessCheck = 'inaccessible';
          outcome = 'inaccessible';
        } else if (issue.statusCategory !== 'done') {
          throw new GovernanceError(
            'EVIDENCE_NOT_COMPLETE',
            `${issue.key} is not done (${issue.status || 'open'}), so it cannot be accepted as evidence yet.`
          );
        }

        if (issue) evidence.sourceStatus = { status: issue.status, statusCategory: issue.statusCategory };
      }

      if (evidence.type === EVIDENCE_TYPES.CONFLUENCE_PAGE) {
        const result = await jira.fetchPages([evidence.sourceReference]);
        const page = result.pages.get(String(evidence.sourceReference));

        if (result.failed.length > 0) {
          evidence.verificationStatus = EVIDENCE_STATUS.UNKNOWN;
          evidence.accessCheck = 'check-failed';
          outcome = 'unknown';
        } else if (!page) {
          evidence.verificationStatus = EVIDENCE_STATUS.INACCESSIBLE;
          evidence.accessCheck = 'inaccessible';
          outcome = 'inaccessible';
        } else {
          evidence.sourceStatus = { version: page.version, updatedAt: page.updatedAt };
        }
      }

      if (outcome === 'unknown' || outcome === 'inaccessible') {
        recordActivity(obligation, {
          at: now,
          actor: ctx.accountId,
          action: 'evidence-unverifiable',
          detail: outcome === 'inaccessible'
            ? 'The evidence source is not accessible to the verifier, so it was not accepted.'
            : 'The evidence source could not be checked, so it was not accepted.'
        });

        settleStatus(obligation, { actor: ctx.accountId, now });
        return;
      }

      evidence.verificationStatus = EVIDENCE_STATUS.VERIFIED;
      evidence.verifiedBy = ctx.accountId;
      evidence.verifiedAt = now;
      evidence.accessCheck = evidence.accessCheck === 'not-checked' ? 'not-checked' : 'accessible';
      evidence.decisionNote = note;
      outcome = 'verified';

      recordActivity(obligation, { at: now, actor: ctx.accountId, action: 'evidence-verified', detail: note || 'Evidence verified.' });

      settleStatus(obligation, { actor: ctx.accountId, now });
    });

    return { ...(await respondWithDetail(ctx, state, payload.obligationId)), outcome };
  }


  async function acknowledge(ctx, payload) {
    const type = payload?.type;

    if (!Object.values(ACKNOWLEDGEMENT_TYPES).includes(type)) {
      throw new GovernanceError('INVALID_ACKNOWLEDGEMENT', 'The acknowledgement type is invalid.');
    }

    if (type === ACKNOWLEDGEMENT_TYPES.RISK_ACKNOWLEDGED) {
      requirePermission(ctx.permissions.canEdit);
    } else {
      requirePermission(ctx.permissions.canBrowse);
    }

    const reason = clip(payload?.reason, LIMITS.MAX_REASON);

    if (!reason) {
      throw new GovernanceError('REASON_REQUIRED', 'Add a note to the acknowledgement.');
    }

    const policyInfo = await loadPolicy(ctx.issue.projectId);

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      await requireAccessible(ctx, obligation);

      if ((obligation.acknowledgements || []).length >= LIMITS.MAX_ACKNOWLEDGEMENTS_PER_OBLIGATION) {
        throw new GovernanceError('LIMIT_REACHED', 'This obligation has reached its acknowledgement limit.');
      }

      const now = clock();

      if (type === ACKNOWLEDGEMENT_TYPES.REVIEW_COMPLETED) {
        requireOpen(obligation);

        const acceptsReview = (obligation.requiredEvidence || []).some(item =>
          item.acceptedTypes.includes(EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT)
        );

        if (!acceptsReview) {
          throw new GovernanceError('INVALID_ACKNOWLEDGEMENT', 'This obligation does not require a review.');
        }

        if (
          policyInfo.policy.requireIndependentVerification &&
          !isIndependent(ctx.accountId, { obligation, changeAssigneeId: ctx.issue.assigneeAccountId })
        ) {
          throw new GovernanceError(
            'INDEPENDENT_VERIFIER_REQUIRED',
            'A review must be recorded by someone other than the obligation owner or the change assignee.'
          );
        }
      }

      const acknowledgement = {
        id: `ack-${idGenerator()}`,
        findingId: obligation.sourceFindingIds?.[0] ?? null,
        checkId: obligation.id,
        actorAccountId: ctx.accountId,
        reason,
        timestamp: now,
        acknowledgementType: type
      };

      obligation.acknowledgements = [...(obligation.acknowledgements || []), acknowledgement];

      if (type === ACKNOWLEDGEMENT_TYPES.REVIEW_COMPLETED) {
        // The recorded review is the evidence; the reviewer is its verifier.
        obligation.evidence.push({
          id: `ev-review-${acknowledgement.id}`,
          type: EVIDENCE_TYPES.REVIEW_ACKNOWLEDGEMENT,
          sourceReference: acknowledgement.id,
          sourceUrl: null,
          description: `Review recorded: ${reason}`,
          verificationStatus: EVIDENCE_STATUS.VERIFIED,
          submittedBy: ctx.accountId,
          submittedAt: now,
          verifiedBy: ctx.accountId,
          verifiedAt: now,
          checkedBy: ctx.accountId,
          lastCheckedAt: now,
          accessCheck: 'not-applicable'
        });

        recordActivity(obligation, { at: now, actor: ctx.accountId, action: 'review-recorded', detail: reason });
        settleStatus(obligation, { actor: ctx.accountId, now });
      } else {
        // Acknowledging a risk records awareness only; status is unchanged.
        recordActivity(obligation, {
          at: now,
          actor: ctx.accountId,
          action: 'risk-acknowledged',
          detail: `${reason} (does not resolve the obligation)`
        });
      }
    });

    return respondWithDetail(ctx, state, payload.obligationId);
  }


  async function waive(ctx, payload) {
    requirePermission(ctx.permissions.canAdminister, 'Only project administrators can waive governance obligations.');
    requireConfirmation(payload);

    const reason = clip(payload?.reason, LIMITS.MAX_REASON);

    if (!reason || reason.length < LIMITS.MIN_WAIVER_REASON) {
      throw new GovernanceError(
        'REASON_REQUIRED',
        `Explain the waiver in at least ${LIMITS.MIN_WAIVER_REASON} characters.`
      );
    }

    const policyInfo = await loadPolicy(ctx.issue.projectId);

    const { state } = await mutate(ctx, async draft => {
      const obligation = findObligation(draft, payload?.obligationId);
      requireOpen(obligation);
      await requireAccessible(ctx, obligation);

      if (!policyInfo.policy.waivableSeverities.includes(obligation.severity)) {
        throw new GovernanceError(
          'WAIVER_NOT_PERMITTED',
          `The project policy does not allow ${obligation.severity} obligations to be waived.`
        );
      }

      const now = clock();

      obligation.waiver = {
        id: `waiver-${idGenerator()}`,
        checkId: obligation.id,
        authorizedBy: ctx.accountId,
        reason,
        timestamp: now,
        originalStatus: obligation.status,
        originalSeverity: obligation.severity,
        policyReference: {
          ruleKey: obligation.ruleKey,
          policySource: policyInfo.source,
          policyVersion: policyInfo.version
        }
      };

      obligation.status = STATUS.WAIVED;
      obligation.statusReason = reason;
      obligation.resolvedAt = now;

      recordActivity(obligation, {
        at: now,
        actor: ctx.accountId,
        action: 'waived',
        detail: `Waived (${obligation.severity}): ${reason}`
      });
    });

    return respondWithDetail(ctx, state, payload.obligationId);
  }


  // -------------------------------------------------------------------
  // Mitigation tasks
  // -------------------------------------------------------------------

  // Deterministic per issue and obligation: the idempotency key stored on
  // the Jira task as a label.
  function taskLabel(issueId, obligationId) {
    return `changelens-gov-${createHash('sha256').update(`${issueId}:${obligationId}`).digest('hex').slice(0, 16)}`;
  }

  function adfText(text) {
    return { type: 'paragraph', content: [{ type: 'text', text: String(text).slice(0, 2000) }] };
  }

  function adfList(items) {
    return {
      type: 'bulletList',
      content: items.slice(0, 20).map(item => ({
        type: 'listItem',
        content: [adfText(item)]
      }))
    };
  }

  function taskDescription(ctx, obligation) {
    const content = [
      adfText(`ChangeLens governance obligation for ${ctx.issue.key} (rule: ${RULE_DEFINITIONS[obligation.ruleKey]?.name || obligation.ruleKey}, severity: ${obligation.severity}).`),
      adfText(`Why: ${obligation.description}`)
    ];

    if (obligation.recommendation) content.push(adfText(`Recommended mitigation: ${obligation.recommendation}`));

    if ((obligation.completionCriteria || []).length > 0) {
      content.push(adfText('Completion criteria:'), adfList(obligation.completionCriteria));
    }

    if ((obligation.requiredEvidence || []).length > 0) {
      content.push(adfText('Required evidence:'), adfList(obligation.requiredEvidence.map(item => item.description)));
    }

    content.push(
      adfText('Completing this task does not verify the obligation: evidence must be submitted and verified in ChangeLens.'),
      adfText(`Obligation ID: ${obligation.id}`)
    );

    return { type: 'doc', version: 1, content };
  }

  async function chooseIssueType(projectId) {
    const types = (await jira.getCreatableIssueTypes(projectId)).filter(type => !type.subtask);

    return types.find(type => type.name.toLowerCase() === 'task') || types[0] || null;
  }

  async function linkTask(taskKey, rootKey) {
    const attempt = await jira.createIssueLink({
      typeName: 'Relates',
      inwardIssueKey: taskKey,
      outwardIssueKey: rootKey
    });

    if (attempt.ok) return true;

    // Sites may rename the default link type.
    const types = await jira.getIssueLinkTypes();
    const fallback = types.find(type => /relat/i.test(type.name)) || types[0];

    if (!fallback || fallback.name === 'Relates') return false;

    const retry = await jira.createIssueLink({
      typeName: fallback.name,
      inwardIssueKey: taskKey,
      outwardIssueKey: rootKey
    });

    return retry.ok;
  }

  async function recordTask(ctx, obligationId, task, label, linked) {
    return mutate(ctx, async draft => {
      const obligation = findObligation(draft, obligationId);
      const now = clock();

      const previous = obligation.mitigationTask;

      obligation.mitigationTask = {
        checkId: obligation.id,
        issueId: task.id,
        issueKey: task.key,
        issueUrl: `/browse/${task.key}`,
        createdBy: previous?.createdBy || ctx.accountId,
        createdAt: previous?.createdAt || now,
        idempotencyKey: label,
        linkStatus: linked ? 'linked' : 'failed',
        linkedAt: linked ? now : null
      };

      // Creating or linking a task never changes the obligation status.
      recordActivity(obligation, {
        at: now,
        actor: ctx.accountId,
        action: previous ? 'mitigation-task-updated' : 'mitigation-task-created',
        detail: `${task.key}${linked ? ' linked to the issue' : ' created; the issue link could not be created'}.`
      });
    });
  }


  async function createMitigationTask(ctx, payload) {
    requirePermission(
      ctx.permissions.canCreateTasks,
      'You need permission to create and link issues in this project.'
    );
    requireConfirmation(payload);

    const obligationId = payload?.obligationId;

    const state = await repository.getState(ctx.issue.id);

    if (!state) {
      throw new GovernanceError('NOT_EVALUATED', 'Governance has not been evaluated for this issue yet.');
    }

    const obligation = findObligation(state, obligationId);

    await requireAccessible(ctx, obligation);

    const label = taskLabel(ctx.issue.id, obligation.id);

    // Already created: return it (and retry a failed link).
    if (obligation.mitigationTask?.issueKey) {
      if (obligation.mitigationTask.linkStatus === 'linked') {
        return { ...(await respondWithDetail(ctx, state, obligationId)), created: false };
      }

      const linked = await linkTask(obligation.mitigationTask.issueKey, ctx.issue.key);
      const { state: saved } = await recordTask(
        ctx,
        obligationId,
        { id: obligation.mitigationTask.issueId, key: obligation.mitigationTask.issueKey },
        label,
        linked
      );

      return { ...(await respondWithDetail(ctx, saved, obligationId)), created: false, linked };
    }

    requireOpen(obligation);

    if (!(await repository.acquireTaskLock(ctx.issue.id, obligation.id, ctx.accountId))) {
      throw new GovernanceError('IN_PROGRESS', 'A mitigation task is already being created for this obligation.');
    }

    try {
      // A task from an earlier attempt that was not recorded is adopted.
      let task = null;

      try {
        task = await jira.findIssueByLabel(label);
      } catch (error) {
        logger.warn?.('[ChangeLens M3] Idempotency search failed.', error?.message);
        throw new GovernanceError('JIRA_UNAVAILABLE', 'Jira could not be checked for an existing task. Try again.');
      }

      let created = false;

      if (!task) {
        const issueType = await chooseIssueType(ctx.issue.projectId);

        if (!issueType) {
          throw new GovernanceError('TASK_TYPE_UNAVAILABLE', 'No suitable issue type is available in this project.');
        }

        const fields = {
          project: { id: ctx.issue.projectId },
          issuetype: { id: issueType.id },
          summary: `[ChangeLens] ${obligation.title}`.slice(0, 250),
          description: taskDescription(ctx, obligation),
          labels: [label, 'changelens-governance']
        };

        // Assign only an owner a person explicitly assigned.
        const assignee = obligation.owner?.assignmentStatus === 'assigned' ? obligation.owner.accountId : null;

        let result = await jira.createIssue(assignee ? { ...fields, assignee: { accountId: assignee } } : fields);

        // The owner may not be assignable in this project; create unassigned.
        if (!result.ok && assignee && result.status === 400) {
          result = await jira.createIssue(fields);
        }

        if (!result.ok) {
          throw new GovernanceError(
            result.status === 401 || result.status === 403 ? 'FORBIDDEN' : 'TASK_CREATION_FAILED',
            result.status === 401 || result.status === 403
              ? 'Jira did not allow you to create the task.'
              : 'Jira could not create the task. Try again.'
          );
        }

        task = { id: result.id, key: result.key };
        created = true;
      }

      const linked = await linkTask(task.key, ctx.issue.key);

      let saved;

      try {
        ({ state: saved } = await recordTask(ctx, obligation.id, task, label, linked));
      } catch (error) {
        logger.error?.('[ChangeLens M3] Task created but not recorded.', error?.code || error?.message);

        // The label lets the next attempt adopt this task.
        throw new GovernanceError(
          'TASK_NOT_RECORDED',
          `${task.key} was created in Jira but could not be recorded. Try again to record it.`
        );
      }

      return { ...(await respondWithDetail(ctx, saved, obligation.id)), created, linked };
    } finally {
      await repository.releaseTaskLock(ctx.issue.id, obligation.id);
    }
  }


  // -------------------------------------------------------------------
  // Policy operations
  // -------------------------------------------------------------------

  async function getPolicy(ctx) {
    requirePermission(ctx.permissions.canBrowse, 'You cannot view this issue.');

    const policyInfo = await loadPolicy(ctx.issue.projectId);

    return { policy: presentPolicy(policyInfo), permissions: permissionsView(ctx) };
  }

  async function updatePolicy(ctx, payload) {
    requirePermission(ctx.permissions.canAdminister, 'Only project administrators can change the governance policy.');
    requireConfirmation(payload);

    const validation = validatePolicyUpdate(payload?.policy);

    if (!validation.valid) {
      throw new GovernanceError('INVALID_POLICY', validation.errors.join(' '));
    }

    const existing = await repository.getPolicy(ctx.issue.projectId).catch(() => null);

    // Updates are merged over the stored policy (partial updates allowed).
    const merged = { ...(existing?.policy || {}), ...validation.value };

    for (const field of ['enabledRules', 'severityThresholds']) {
      if (validation.value[field]) {
        merged[field] = { ...(existing?.policy?.[field] || {}), ...validation.value[field] };
      }
    }

    await repository.savePolicy(ctx.issue.projectId, merged, { accountId: ctx.accountId, now: clock() });

    return getPolicy(ctx);
  }


  return {
    loadPolicy,
    getOverview,
    getObligations,
    getObligation,
    evaluate,
    moduleResult,
    previewModuleResult,
    assignOwner,
    updateStatus,
    submitEvidence,
    verifyEvidence,
    acknowledge,
    waive,
    createMitigationTask,
    getPolicy,
    updatePolicy
  };
}
