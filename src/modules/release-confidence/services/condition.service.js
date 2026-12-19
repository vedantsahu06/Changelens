/**
 * Release conditions for M5 — Release Confidence.
 *
 * A release condition is one thing that has to be true before the change
 * can be released, with its current state. Conditions come from:
 *
 *   1. Every risk in M4's risk register (one condition per risk, so the
 *      risk counts agree with M4). The condition's progress follows M4's
 *      coverage (unaddressed / in progress / covered by completed work)
 *      and its gate follows the priority of the actions that mitigate it.
 *   2. Checks that are already passed and therefore not M4 risks:
 *      prerequisites M1 found resolved and M3 obligations that are
 *      satisfied. They show progress and count towards the score.
 *   3. Governance that could not be assessed because M3 results are not
 *      available. Missing governance is "not verified", never "passed".
 *
 * Gate rules (first match wins):
 *
 *   passed    completed connected work covers the risk, or the check is
 *             satisfied
 *   blocker   an open "must do before release" action mitigates it AND
 *             the risk itself is serious (critical or high severity, or
 *             unfinished prerequisite work). A low or medium risk is not
 *             a blocker just because a shared must-do action also covers
 *             it. Every must-do action still clears at least one blocker:
 *             if none of its risks is serious, its most severe risk is
 *             the blocker, so "must do" and "blocks release" always agree.
 *   unknown   its evidence could not be checked (unknown severity, an
 *             evidence gap, or an M3 status that says it was not checked)
 *   warning   an open "must do" or "should do before release" action
 *             mitigates it, or it is a critical or high risk
 *   advisory  anything else (low risks, rollout or follow-up work only)
 */

import {
  CATEGORY_DIMENSION,
  GOVERNANCE_SATISFIED,
  GOVERNANCE_UNVERIFIED,
  GATE_LABELS,
  SEVERITY_ORDER
} from '../config/release-confidence.config.js';

import {
  isUsable
} from './module-inputs.service.js';


const PRIORITY_WORDS = {
  P1: 'must do before release',
  P2: 'should do before release',
  P3: 'follow-up'
};


function unique(values) {

  return [...new Set((values || []).filter(value => value !== null && value !== undefined && value !== ''))];

}


function normalizeStatus(value) {

  return String(value || '').trim().toLowerCase();

}


function severityOf(value) {

  return SEVERITY_ORDER.includes(value) ? value : 'medium';

}


/**
 * Dimension for an M4 risk. Evidence gaps belong to the module whose
 * evidence is missing.
 */
function dimensionFor(risk) {

  if (risk.category === 'evidence-gap') {
    return risk.source === 'M1' ? 'impact' : risk.source === 'M3' ? 'validation' : 'historical';
  }

  return CATEGORY_DIMENSION[risk.category] ||
    (risk.source === 'M3' ? 'validation' : risk.source === 'M1' ? 'impact' : 'historical');

}


/**
 * Index of M3 statuses by finding / obligation ID.
 */
function governanceStatuses(m3) {

  const statuses = new Map();

  if (!isUsable(m3)) return statuses;

  for (const item of [...(m3.findings || []), ...(m3.data?.obligations || [])]) {
    if (item?.id && !statuses.has(item.id)) {
      statuses.set(item.id, normalizeStatus(item.status));
    }
  }

  return statuses;

}


function summarizeAction(action) {

  return {
    id: action.id,
    title: action.title,
    rank: action.rank ?? null,
    priority: action.priority?.level || null,
    phase: action.phase || null,
    status: action.status || 'proposed',
    completionCriteria: action.completionCriteria || null,
    owner: action.owner?.displayName || null,
    verification: action.plan?.verification?.state || null
  };

}


function isOpen(action) {

  return action.status !== 'done';

}


function isMustDoBeforeRelease(action) {

  return isOpen(action) && action.priority?.level === 'P1' && action.phase === 'before-release';

}


function isShouldDoBeforeRelease(action) {

  return isOpen(action) &&
    action.phase === 'before-release' &&
    (action.priority?.level === 'P1' || action.priority?.level === 'P2');

}


/**
 * Why open actions are still open when their Jira work is finished: S2
 * (Verification) has not verified them, or verification failed. Returns
 * null when no open action is in that situation.
 */
function verificationNote(open) {

  const finished = open.filter(action => action.plan?.workStatus === 'done' && action.plan?.verification);

  if (finished.length === 0) return null;

  const failed = finished.filter(action => ['failed', 'closed-without-fix'].includes(action.plan.verification.state));

  if (failed.length > 0) {
    return `Verification of ${failed.map(action => action.title).join('; ')} did not pass, so the plan needs to be reassessed.`;
  }

  return `${finished.map(action => action.title).join('; ')} ${finished.length === 1 ? 'is' : 'are'} done in Jira but not verified yet. Record the verification with proof to clear it.`;

}


/**
 * Gate, progress and the reason for one M4 risk.
 */
export function classifyRisk(risk, actions, { governanceStatus = null } = {}) {

  const open = actions.filter(isOpen);

  const governanceUnverified =
    risk.source === 'M3' && governanceStatus && GOVERNANCE_UNVERIFIED.has(governanceStatus);

  const unverified = risk.severity === 'unknown' || risk.category === 'evidence-gap' || governanceUnverified;

  let progress;

  if (risk.status === 'addressed') progress = 'addressed';
  else if (risk.status === 'in-progress') progress = 'in-progress';
  else progress = unverified ? 'unverified' : 'open';


  if (progress === 'addressed') {
    return {
      gate: 'passed',
      progress,
      reason: actions.some(action => action.status === 'done' && action.plan?.verification?.state === 'verified')
        ? 'Verified mitigation work covers this risk.'
        : 'Completed Jira work covers this risk. Confirm the work before approving the release.'
    };
  }

  const mustDo = open.filter(isMustDoBeforeRelease);

  const serious =
    risk.severity === 'critical' ||
    risk.severity === 'high' ||
    risk.category === 'blocker';

  const pendingVerification = verificationNote(mustDo.length > 0 ? mustDo : open);

  if (mustDo.length > 0 && serious) {
    return {
      gate: 'blocker',
      progress,
      reason: verificationNote(mustDo) ||
        `The plan says ${mustDo.length === 1 ? 'this action' : 'these actions'} must be done before release: ${mustDo.map(action => action.title).join('; ')}.`
    };
  }

  if (unverified) {
    return {
      gate: 'unknown',
      progress,
      reason: governanceUnverified
        ? 'Change Governance could not check this obligation, so it is not counted as met.'
        : 'Some sources could not be checked, so this area is not verified. Missing evidence is not evidence of safety.'
    };
  }

  if (mustDo.length > 0) {
    return {
      gate: 'warning',
      progress,
      reason: pendingVerification || `${mustDo.map(action => action.title).join('; ')} (a must-do action for more serious risks) also covers this ${risk.severity}-severity risk. On its own it does not block release, but it should be cleared before release.`
    };
  }

  const shouldDo = open.filter(isShouldDoBeforeRelease);

  if (shouldDo.length > 0 || risk.severity === 'critical' || risk.severity === 'high') {
    return {
      gate: 'warning',
      progress,
      reason: pendingVerification ? pendingVerification : shouldDo.length > 0
        ? `The plan recommends clearing it before release: ${shouldDo.map(action => action.title).join('; ')}.`
        : `This is a ${risk.severity}-severity risk that is not covered by completed work yet.`
    };
  }

  return {
    gate: 'advisory',
    progress,
    reason: open.length > 0
      ? `Only rollout or follow-up work remains: ${open.map(action => `${action.title} (${PRIORITY_WORDS[action.priority?.level] || 'planned'})`).join('; ')}.`
      : 'Low risk; review it when convenient.'
  };

}


function clearedByFor(gate, actions) {

  const open = actions.filter(isOpen).sort((left, right) => (left.rank ?? 999) - (right.rank ?? 999));

  if (gate === 'passed') return null;

  const first = (gate === 'blocker' ? open.filter(isMustDoBeforeRelease) : open)[0] || open[0];

  if (!first) return null;

  return first.completionCriteria
    ? `${first.title}: ${first.completionCriteria}`
    : first.title;

}


function conditionKey(riskId) {

  return String(riskId).replace(/^M4:risk:/, '');

}


/**
 * Builds the release conditions.
 */
export function buildConditions({ m1, m3, m4 }) {

  const conditions = [];

  const risks = m4?.data?.risks || [];

  const actionsById = new Map((m4?.data?.actions || []).map(action => [action.id, action]));

  const statuses = governanceStatuses(m3);


  // 1. One condition per M4 risk.

  for (const risk of risks) {

    const actions = (risk.actionIds || [])
      .map(id => actionsById.get(id))
      .filter(Boolean);

    const classification = classifyRisk(risk, actions, {
      governanceStatus: risk.source === 'M3' ? statuses.get(risk.sourceFindingId) || null : null
    });

    conditions.push({
      id: `M5:condition:${conditionKey(risk.id)}`,
      riskId: risk.id,
      isRisk: true,
      origin: 'M4',
      source: risk.source,
      sources: risk.sources || [risk.source],
      sourceFindingIds: risk.sourceFindingIds || [],
      category: risk.category,
      dimension: dimensionFor(risk),
      severity: severityOf(risk.severity),
      title: risk.title,
      description: risk.description || null,
      gate: classification.gate,
      gateLabel: GATE_LABELS[classification.gate],
      progress: classification.progress,
      reason: classification.reason,
      clearedBy: clearedByFor(classification.gate, actions),
      actions: actions
        .sort((left, right) => (left.rank ?? 999) - (right.rank ?? 999))
        .map(summarizeAction),
      issueKey: risk.issueKey || null,
      entityIds: unique(risk.entityIds),
      evidenceRefs: unique(risk.evidenceRefs)
    });

  }


  // 1b. Every open must-do action clears at least one blocker. When all
  // the risks it covers are low or medium, its most severe risk becomes
  // the blocker, so the plan's "must do before release" never sits next
  // to a "no blockers" verdict.

  for (const action of actionsById.values()) {

    if (!isMustDoBeforeRelease(action)) continue;

    const covered = conditions.filter(condition =>
      condition.gate !== 'passed' &&
      condition.actions.some(item => item.id === action.id)
    );

    if (covered.length === 0 || covered.some(condition => condition.gate === 'blocker')) continue;

    const worst = [...covered].sort((left, right) =>
      SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity)
    )[0];

    worst.gate = 'blocker';
    worst.gateLabel = GATE_LABELS.blocker;
    worst.reason = `The plan says ${action.title} must be done before release, and this is the most serious risk it addresses.`;
    worst.clearedBy = action.completionCriteria ? `${action.title}: ${action.completionCriteria}` : action.title;

  }


  // 2a. Prerequisites M1 found already resolved.

  for (const blocker of m1?.data?.blockers || []) {

    if (!blocker?.key || blocker.state !== 'resolved') continue;

    conditions.push({
      id: `M5:condition:prerequisite-done:${blocker.key}`,
      riskId: null,
      isRisk: false,
      origin: 'M1',
      source: 'M1',
      category: 'prerequisite-done',
      dimension: 'dependency',
      severity: blocker.direct ? 'high' : 'medium',
      title: `Prerequisite done: ${blocker.key}${blocker.summary ? ` ${blocker.summary}` : ''}`,
      description: `${blocker.direct ? 'Work this change depends on directly' : 'Upstream work'} is resolved in Jira.`,
      gate: 'passed',
      gateLabel: GATE_LABELS.passed,
      progress: 'passed',
      reason: 'The prerequisite is resolved in Jira.',
      clearedBy: null,
      actions: [],
      issueKey: blocker.key,
      entityIds: [`issue:${blocker.key}`],
      evidenceRefs: []
    });

  }


  // 2b / 3. Governance.

  if (isUsable(m3)) {

    const seen = new Set();

    for (const item of [...(m3.findings || []), ...(m3.data?.obligations || [])]) {

      if (!item?.id || seen.has(item.id)) continue;

      seen.add(item.id);

      if (!GOVERNANCE_SATISFIED.has(normalizeStatus(item.status))) continue;

      conditions.push({
        id: `M5:condition:governance-met:${item.id}`,
        riskId: null,
        isRisk: false,
        origin: 'M3',
        source: 'M3',
        category: 'governance-met',
        dimension: 'validation',
        severity: severityOf(item.severity === 'informational' ? 'low' : item.severity),
        title: `Met: ${item.title || 'Governance obligation'}`,
        description: item.description || null,
        gate: 'passed',
        gateLabel: GATE_LABELS.passed,
        progress: 'passed',
        reason: 'Change Governance reports this obligation as met.',
        clearedBy: null,
        actions: [],
        issueKey: null,
        entityIds: unique(item.graphNodeIds || item.entityIds || []),
        evidenceRefs: unique(item.evidenceRefs || [])
      });

    }

  }

  if (!isUsable(m3) || m3.status === 'partial') {

    conditions.push({
      id: 'M5:condition:governance-unassessed',
      riskId: null,
      isRisk: false,
      origin: 'M5',
      source: 'M3',
      category: 'governance-unassessed',
      dimension: 'validation',
      severity: 'unknown',
      title: 'Required reviews and approvals are not verified',
      description: 'Change Governance evidence is incomplete or unavailable, so not all required reviews, approvals and documentation updates could be checked.',
      gate: 'unknown',
      gateLabel: GATE_LABELS.unknown,
      progress: 'unverified',
      reason: 'Governance coverage is incomplete, so unchecked requirements are not counted as passed.',
      clearedBy: 'Confirm the required reviews, approvals and documentation updates for this change manually.',
      actions: [],
      issueKey: null,
      entityIds: [],
      evidenceRefs: []
    });

  }


  return conditions;

}
