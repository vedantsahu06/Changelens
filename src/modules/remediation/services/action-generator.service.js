/**
 * Mitigation action generation for M4 — Remediation Intelligence.
 *
 * Turns the risk register into concrete mitigation actions. Every risk
 * gets at least one action, and every action states:
 *
 *   - what to do (title and steps),
 *   - why (the risks it mitigates and their evidence),
 *   - when it is done (completion criteria and expected evidence),
 *   - who could own it (from Jira assignees M1 collected), and
 *   - whether connected work already covers it (status).
 *
 * Action sources, from most to least specific:
 *
 *   1. Explicit dependencies (M1): resolve blockers, coordinate with
 *      dependent work, confirm affected services.
 *   2. History (M2): reuse proven fixes, run M2's prevention checks,
 *      apply documented postmortem lessons, review fixes that did not
 *      hold.
 *   3. Safeguard playbook: generic engineering safeguards for failure
 *      mechanisms that history flags but no previous fix covers.
 *   4. Containment: staged rollout, rollback and monitoring when the
 *      blast radius or historical risk is high.
 *   5. Governance obligations (M3), when available.
 *   6. Evidence gaps: missing sources become explicit checks, because
 *      missing evidence is never evidence of safety.
 *
 * The same action can mitigate several risks (for example one
 * idempotency test covers a recurring pattern and a previous incident);
 * actions are merged by identifier.
 */

import {
  resolveFixCoverage
} from './historical-fix.service.js';

import {
  buildVerifiedOutcomeRefs,
  buildVerifiedOutcomeByMechanism
} from './verified-outcome.service.js';

import {
  getMechanismLabel
} from '../../incident-memory/index.js';

import {
  SAFEGUARD_PLAYBOOK,
  CONTAINMENT_PLAYBOOK,
  ACTION_EFFORT,
  LIMITS
} from '../config/remediation.config.js';


const STATUS = Object.freeze({
  PROPOSED: 'proposed',
  IN_PROGRESS: 'in-progress',
  DONE: 'done'
});

export const ACTION_STATUS = STATUS;


function unique(values) {

  return [...new Set((values || []).filter(value => value !== null && value !== undefined && value !== ''))];

}


function clip(text, length = 160) {

  if (typeof text !== 'string') return text;

  const clean = text.replace(/\s+/g, ' ').trim();

  return clean.length > length ? `${clean.slice(0, length - 1)}…` : clean;

}


function slug(value) {

  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'item';

}


function lowerLabel(mechanism) {

  return String(getMechanismLabel(mechanism)).toLowerCase();

}


/**
 * Work status of a Jira issue as M1/M2 report it.
 */
function workStatus(item) {

  if (!item) return STATUS.PROPOSED;

  if (item.statusCategory === 'done' || item.state === 'resolved') return STATUS.DONE;

  if (item.statusCategory === 'indeterminate') return STATUS.IN_PROGRESS;

  return STATUS.PROPOSED;

}


/**
 * Collects actions, merging repeated actions by ID.
 */
class ActionCollector {

  constructor() {

    this.actions = new Map();

  }


  add(action) {

    const existing = this.actions.get(action.id);

    if (!existing) {

      this.actions.set(action.id, {
        mechanisms: [],
        historicalBasis: [],
        evidenceRefs: [],
        entityIds: [],
        trackedBy: [],
        stakeholders: [],
        cautions: [],
        hiddenRisk: false,
        directBlocker: false,
        ...action,
        effort: action.effort || ACTION_EFFORT[action.type] || 'medium',
        mitigates: unique(action.mitigates)
      });

      return this.actions.get(action.id);

    }

    existing.mitigates = unique([...existing.mitigates, ...(action.mitigates || [])]);
    existing.mechanisms = unique([...existing.mechanisms, ...(action.mechanisms || [])]);
    existing.historicalBasis = unique([...existing.historicalBasis, ...(action.historicalBasis || [])]);
    existing.evidenceRefs = unique([...existing.evidenceRefs, ...(action.evidenceRefs || [])]);
    existing.entityIds = unique([...existing.entityIds, ...(action.entityIds || [])]);
    existing.cautions = unique([...existing.cautions, ...(action.cautions || [])]);
    existing.hiddenRisk = existing.hiddenRisk || Boolean(action.hiddenRisk);
    existing.directBlocker = existing.directBlocker || Boolean(action.directBlocker);

    return existing;

  }


  has(id) {

    return this.actions.has(id);

  }


  list() {

    return [...this.actions.values()];

  }

}


/**
 * Ownership hints from M1's stakeholders (assignees of work in the blast
 * radius) and the change assignee. An owner is a suggestion for the plan;
 * the approving engineer confirms it.
 */
function createOwnerResolver(m1, change) {

  const byIssue = new Map();

  for (const stakeholder of m1?.data?.stakeholders || []) {
    for (const key of stakeholder.issueKeys || []) {
      if (!byIssue.has(key)) {
        byIssue.set(key, stakeholder);
      }
    }
  }

  return {

    forIssue(key) {

      const stakeholder = byIssue.get(key);

      return stakeholder?.accountId
        ? {
            accountId: stakeholder.accountId,
            displayName: stakeholder.displayName || null,
            basis: `Assignee of ${key}`
          }
        : null;

    },

    forChange() {

      if (change.assignee) {
        return {
          ...change.assignee,
          basis: `Assignee of ${change.key}`
        };
      }

      const stakeholder = change.key ? byIssue.get(change.key) : null;

      return stakeholder?.accountId
        ? {
            accountId: stakeholder.accountId,
            displayName: stakeholder.displayName || null,
            basis: `Assignee of ${change.key}`
          }
        : null;

    }

  };

}


// ---------------------------------------------------------------------
// Builders for individual actions
// ---------------------------------------------------------------------

function preventionTestAction(check, change, owners) {

  const coverage = check.coverage || {};

  const status = coverage.status === 'implemented'
    ? STATUS.DONE
    : coverage.status === 'planned'
      ? STATUS.IN_PROGRESS
      : STATUS.PROPOSED;

  return {
    id: `M4:action:test:${check.mechanism}`,
    type: 'test',
    title: check.title,
    description: check.hiddenRisk
      ? `Past root causes name ${lowerLabel(check.mechanism)}, although ${change.key} does not mention it. Verify it explicitly.`
      : `History involving ${lowerLabel(check.mechanism)} shows this needs to be verified for ${change.key}.`,
    steps: [check.check].filter(Boolean),
    completionCriteria: check.title
      ? `The ${String(check.title).charAt(0).toLowerCase()}${String(check.title).slice(1)} runs against ${change.key} and passes.`
      : `A test for this scenario runs against ${change.key} and passes.`,
    expectedEvidence: check.expectedEvidence || null,
    mechanisms: [check.mechanism],
    basis: 'history',
    historicalBasis: check.sourceRecordKeys || [],
    evidenceRefs: check.evidenceRefs || [],
    entityIds: (check.sourceRecordKeys || []).map(key => `issue:${key}`),
    hiddenRisk: Boolean(check.hiddenRisk),
    rootCauseSupport: check.rootCauseSupport || 0,
    status,
    trackedBy: (coverage.workItems || []).map(item => ({
      key: item.key,
      summary: item.summary || null,
      status: item.status || null
    })),
    owner: owners.forChange(),
    sourceRefs: [check.id]
  };

}


function reuseFixAction(reference, fix, change, owners) {

  const pullRequests = (reference.pullRequests || [])
    .map(pullRequest => pullRequest.title)
    .filter(Boolean);

  const steps = [
    reference.fixStatement
      ? `Review how ${reference.key} was fixed: ${clip(reference.fixStatement, 220)}`
      : `Review how ${reference.key} was fixed (resolution: ${reference.resolution || 'not recorded'}).`,
    pullRequests.length > 0
      ? `Start from its implementation: ${pullRequests.join('; ')}.`
      : null,
    `Confirm it applies to ${change.key}: same component or service, same technology and the same failure mode.`,
    'Keep the regression test that proves the fix works.'
  ].filter(Boolean);

  return {
    id: `M4:action:reuse-fix:${reference.key}`,
    type: 'fix-reuse',
    title: `Reuse the proven fix from ${reference.key}`,
    description: `${reference.key} (${clip(reference.summary || 'untitled', 90)}) was resolved effectively and covers ${(reference.coveredMechanisms || []).map(lowerLabel).join(', ') || 'the same failure'}.`,
    steps,
    completionCriteria: `The approach from ${reference.key} is applied to ${change.key} and covered by a passing regression test.`,
    expectedEvidence: 'Merged change applying the referenced fix, with its regression test.',
    mechanisms: reference.coveredMechanisms || [],
    basis: 'history',
    historicalBasis: [reference.key],
    evidenceRefs: [reference.evidenceRef || `M2:evidence:issue:${reference.key}`],
    entityIds: [`issue:${reference.key}`],
    compatibility: fix?.compatibility ?? null,
    cautions: fix?.cautions || [],
    status: STATUS.PROPOSED,
    owner: owners.forChange()
  };

}


function verifiedOutcomeAction(reference, change, owners) {

  const steps = [
    `Review the verified outcome from ${reference.sourceIssueKey}: ${clip(reference.actionTitle, 220)}.`,
    reference.lesson
      ? `Apply the retained lesson: ${clip(reference.lesson, 240)}`
      : null,
    reference.completionCriteria
      ? `Meet the same definition of done: ${clip(reference.completionCriteria, 220)}`
      : null,
    `Confirm it applies to ${change.key}: same failure mechanism and context.`
  ].filter(Boolean);

  return {
    id: reference.actionId,
    type: 'fix-reuse',
    title: `Reuse the verified outcome from ${reference.sourceIssueKey}`,
    description: `${reference.sourceIssueKey} verified "${clip(reference.actionTitle, 110)}" for ${(reference.sharedMechanisms.length > 0 ? reference.sharedMechanisms : reference.mechanisms).map(lowerLabel).join(', ') || 'the same failure mechanism'}.`,
    steps,
    completionCriteria: reference.completionCriteria
      ? `${clip(reference.completionCriteria, 240)} (as verified for ${reference.sourceIssueKey}).`
      : `The verified approach from ${reference.sourceIssueKey} is applied to ${change.key} and covered by a passing regression test.`,
    expectedEvidence: reference.expectedEvidence
      || `Evidence that the verified approach works for ${change.key}, like the proof used for ${reference.sourceIssueKey}.`,
    mechanisms: reference.mechanisms,
    basis: 'verified-outcome',
    historicalBasis: [reference.sourceIssueKey],
    evidenceRefs: [reference.evidenceRef],
    entityIds: [`issue:${reference.sourceIssueKey}`],
    verifiedOutcomeId: reference.id,
    cautions: [
      'Verified for an earlier change; confirm it fits this change before reusing it.',
      ...(reference.cautions || [])
    ],
    status: STATUS.PROPOSED,
    owner: owners.forChange()
  };

}


function safeguardAction(mechanism, change, owners, historicalKeys) {

  const playbook = SAFEGUARD_PLAYBOOK[mechanism];

  if (!playbook) return null;

  return {
    id: `M4:action:safeguard:${mechanism}`,
    type: 'safeguard',
    title: playbook.title,
    description: `No previous fix covers ${lowerLabel(mechanism)} for ${change.key}, so a safeguard needs to be designed for this change.`,
    steps: playbook.steps,
    completionCriteria: `The safeguard is implemented in ${change.key} and verified: ${playbook.verification}`,
    expectedEvidence: playbook.verification,
    mechanisms: [mechanism],
    basis: 'playbook',
    historicalBasis: historicalKeys || [],
    evidenceRefs: (historicalKeys || []).map(key => `M2:evidence:issue:${key}`),
    entityIds: (historicalKeys || []).map(key => `issue:${key}`),
    cautions: ['Generic engineering practice for this failure mechanism; adapt it to the code base.'],
    status: STATUS.PROPOSED,
    owner: owners.forChange()
  };

}


// ---------------------------------------------------------------------
// Main generator
// ---------------------------------------------------------------------

/**
 * Generates mitigation actions for every risk.
 *
 * @returns {Array} actions (unprioritised)
 */
export function generateActions({ risks, m1, m2, change, historical }) {

  const collector = new ActionCollector();

  const owners = createOwnerResolver(m1, change);

  const data = m2?.data || {};

  const strategy = data.resolutionStrategy || { references: [], uncoveredMechanisms: [] };

  const checksById = new Map((data.preventionChecks || []).map(check => [check.id, check]));

  const checksByMechanism = new Map((data.preventionChecks || []).map(check => [check.mechanism, check]));

  const fixesByKey = new Map((historical?.fixes || []).map(fix => [fix.key, fix]));

  const fixCoverage = resolveFixCoverage(strategy, historical);

  const references = fixCoverage.references;

  // S3 retained verified outcomes, grouped by failure mechanism.
  const verifiedOutcomes = buildVerifiedOutcomeRefs(m2);

  const verifiedByMechanism = buildVerifiedOutcomeByMechanism(verifiedOutcomes);

  const recordKeysByMechanism = new Map();

  for (const match of data.historicalMatches || []) {
    if ((match.recordClass || 'HISTORICAL') !== 'HISTORICAL') continue;
    for (const mechanism of match.mechanisms || []) {
      if (!recordKeysByMechanism.has(mechanism)) recordKeysByMechanism.set(mechanism, []);
      recordKeysByMechanism.get(mechanism).push(match.key);
    }
  }


  // Fix actions per mechanism: a proven fix when history has one,
  // otherwise a playbook safeguard.

  function fixActionsFor(mechanism, riskId) {

    const ids = [];

    const covering = references.filter(reference =>
      (reference.coveredMechanisms || []).includes(mechanism)
    );

    if (covering.length > 0) {

      for (const reference of covering) {
        const action = collector.add({
          ...reuseFixAction(reference, fixesByKey.get(reference.key), change, owners),
          mitigates: [riskId]
        });
        ids.push(action.id);
      }

      return ids;

    }

    const verified = (verifiedByMechanism.get(mechanism) || [])[0];

    if (verified) {

      const action = collector.add({
        ...verifiedOutcomeAction(verified, change, owners),
        mitigates: [riskId]
      });

      ids.push(action.id);

      return ids;

    }

    const safeguard = safeguardAction(
      mechanism,
      change,
      owners,
      (recordKeysByMechanism.get(mechanism) || []).slice(0, 3)
    );

    if (safeguard) {
      ids.push(collector.add({ ...safeguard, mitigates: [riskId] }).id);
    }

    return ids;

  }


  function testActionFor(check, riskId) {

    if (!check) return null;

    return collector.add({
      ...preventionTestAction(check, change, owners),
      mitigates: [riskId]
    }).id;

  }


  let lessonActions = 0;

  // Risks whose action is added after the loop (containment).
  const containmentCovered = new Set();


  for (const risk of risks) {

    const before = collector.list().filter(action => action.mitigates.includes(risk.id)).length;

    switch (risk.category) {

      case 'blocker': {

        const issue = risk.issue || {};

        const key = risk.issueKey;

        const parent = (issue.path || []).length >= 2
          ? issue.path[issue.path.length - 2]
          : change.key;

        if (issue.state === 'unknown' || risk.severity === 'unknown') {

          collector.add({
            id: `M4:action:confirm-blocker:${key}`,
            type: 'investigation',
            title: `Confirm the status of ${key}`,
            description: `${key} blocks ${risk.direct ? change.key : parent}, but its status could not be read. An unknown blocker must be treated as open.`,
            steps: [
              `Open ${key} and check whether it is finished.`,
              `If it is still open, plan it like any other blocker of ${change.key}.`
            ],
            completionCriteria: `The status of ${key} is confirmed and recorded.`,
            expectedEvidence: `${key} status visible in Jira.`,
            basis: 'explicit',
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            directBlocker: risk.direct,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

          break;

        }

        collector.add({
          id: `M4:action:resolve-blocker:${key}`,
          type: 'dependency',
          title: risk.direct
            ? `Finish ${key} before releasing ${change.key}`
            : `Make sure ${key} finishes in time (it blocks ${parent})`,
          description: risk.direct
            ? `${change.key} is blocked by ${key}${issue.summary ? ` (${clip(issue.summary, 90)})` : ''}, which is ${issue.status || 'not finished'}.`
            : `${key} blocks ${parent}, which ${change.key} depends on. A delay propagates to this change.`,
          steps: risk.direct
            ? [
                `Agree a completion date for ${key} with its owner.`,
                `If ${key} cannot finish in time, re-plan the release or descope the part of ${change.key} that needs it.`
              ]
            : [
                `Check with the owner of ${key} that it will finish before ${parent} needs it.`,
                `Escalate early if ${key} is at risk; it delays ${change.key} indirectly.`
              ],
          completionCriteria: `${key} is resolved in Jira, or the dependency is removed with a recorded reason.`,
          expectedEvidence: `${key} in a done status.`,
          basis: 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          directBlocker: risk.direct,
          status: workStatus(issue) === STATUS.IN_PROGRESS ? STATUS.IN_PROGRESS : STATUS.PROPOSED,
          trackedBy: [{ key, summary: issue.summary || null, status: issue.status || null }],
          owner: owners.forIssue(key) || owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'dependent': {

        const issue = risk.issue || {};

        const key = risk.issueKey;

        const counterpart = owners.forIssue(key);

        collector.add({
          id: `M4:action:coordinate:${key}`,
          type: 'coordination',
          title: `Agree the rollout with the owner of ${key}`,
          description: `${key}${issue.summary ? ` (${clip(issue.summary, 90)})` : ''} ${risk.direct ? 'waits on' : 'indirectly depends on'} ${change.key}. Changes in behaviour or timing affect it.`,
          steps: [
            `Tell the owner of ${key} what ${change.key} changes and when it will ship.`,
            `Confirm that ${key} still works with the new behaviour, or agree the order of the two changes.`
          ],
          completionCriteria: `The owner of ${key} has acknowledged the change and the release order is agreed.`,
          expectedEvidence: `Comment or decision recorded on ${key} or ${change.key}.`,
          basis: 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          stakeholders: counterpart ? [counterpart] : [],
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'service': {

        const service = risk.service || {};

        const name = service.name || 'the service';

        if (service.classification === 'potential') {

          collector.add({
            id: `M4:action:confirm-service:${risk.serviceId}`,
            type: 'investigation',
            title: `Confirm whether ${name} is affected`,
            description: service.propagatedFrom
              ? `${name} depends on ${service.propagatedFrom.name}, which the change may affect. The impact is possible, not confirmed.`
              : `${name} matches this change only by label. The impact is possible, not confirmed.`,
            steps: [
              `Check whether the code paths ${change.key} touches call ${name}.`,
              `If they do, include ${name} in testing and rollout monitoring; if not, record why it is unaffected.`
            ],
            completionCriteria: `It is recorded whether ${name} is affected, with the reason.`,
            expectedEvidence: 'A short note on the change explaining why the service is or is not affected.',
            basis: 'potential',
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        if (service.tier === null || service.tier === undefined || service.metadataStatus !== 'collected') {

          collector.add({
            id: `M4:action:service-criticality:${risk.serviceId}`,
            type: 'investigation',
            title: `Find out how critical ${name} is`,
            description: `The tier of ${name} is not recorded, so the impact of a failure cannot be judged. Unknown criticality is not low criticality.`,
            steps: [
              `Ask the owners of ${name} for its tier or business criticality.`,
              'Record it in Assets so future changes are assessed correctly.'
            ],
            completionCriteria: `The tier of ${name} is known and recorded.`,
            expectedEvidence: 'Service tier in Assets.',
            basis: 'potential',
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        // Inferred or explicit services are covered by the containment
        // actions added after this loop (monitoring, staged rollout).
        if (service.classification !== 'potential') {
          containmentCovered.add(risk.id);
        }

        break;

      }

      case 'documentation': {

        const document = risk.document || {};

        collector.add({
          id: `M4:action:documentation:${risk.documentId}`,
          type: 'documentation',
          title: `Review "${clip(document.title || 'the linked page', 80)}" for needed updates`,
          description: `This page mentions ${change.key}. Update it if the change alters behaviour, recovery steps or configuration it describes.`,
          steps: [
            'Read the page against the planned change.',
            'Update steps, diagrams or configuration that will no longer be correct.'
          ],
          completionCriteria: 'The page has been reviewed and, if needed, updated for the new behaviour.',
          expectedEvidence: 'A page revision after the change, or a note that no update is needed.',
          basis: 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          link: document.webUrl || null,
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'verified-outcome': {

        for (const reference of verifiedOutcomes) {

          if (reference.id && risk.outcomeIds?.length > 0 && !risk.outcomeIds.includes(reference.id)) {
            continue;
          }

          collector.add({
            ...verifiedOutcomeAction(reference, change, owners),
            mitigates: [risk.id]
          });

        }

        if (collector.list().filter(action => action.mitigates.includes(risk.id)).length === 0) {

          collector.add({
            id: 'M4:action:review-verified-outcomes',
            type: 'investigation',
            title: 'Review retained verified outcomes from earlier changes',
            description: 'Knowledge Retention has verified outcomes that may apply to this change.',
            steps: [
              'Open the retained outcomes in the Knowledge Retention section.',
              `Confirm which verified mitigation fits ${change.key}, or record why none applies.`
            ],
            completionCriteria: 'It is recorded whether a retained verified outcome applies to this change.',
            expectedEvidence: 'Plan item or review note referencing the retained outcome.',
            basis: 'verified-outcome',
            evidenceRefs: [],
            entityIds: risk.entityIds || [],
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        break;

      }

      case 'recurring-failure': {

        const check = checksByMechanism.get(risk.mechanism) ||
          (risk.preventionCheckIds || []).map(id => checksById.get(id)).find(Boolean);

        testActionFor(check, risk.id);

        fixActionsFor(risk.mechanism, risk.id);

        break;

      }

      case 'unverified-safeguard': {

        testActionFor(checksByMechanism.get(risk.mechanism), risk.id);

        fixActionsFor(risk.mechanism, risk.id);

        break;

      }

      case 'historical-failure': {

        const match = risk.match || {};

        const key = risk.issueKey;

        for (const id of risk.preventionCheckIds || []) {
          testActionFor(checksById.get(id), risk.id);
        }

        for (const reference of references.filter(item => item.key === key)) {
          collector.add({
            ...reuseFixAction(reference, fixesByKey.get(key), change, owners),
            mitigates: [risk.id]
          });
        }

        if (match.fixEffectiveness === 'unresolved') {

          collector.add({
            id: `M4:action:resolve-history:${key}`,
            type: 'investigation',
            title: `Decide whether ${key} must be fixed first`,
            description: `${key} is not resolved yet and is related to ${change.key}. Shipping on top of an open failure can make it worse.`,
            steps: [
              `Review ${key} with its owner.`,
              `Either fix ${key} before ${change.key} ships, or record why ${change.key} does not make it worse.`
            ],
            completionCriteria: `${key} is resolved, or a recorded decision explains why ${change.key} can ship first.`,
            expectedEvidence: `${key} status or a decision comment.`,
            basis: risk.relationship === 'INFERRED' ? 'inferred' : 'explicit',
            historicalBasis: [key],
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        } else if (collector.list().filter(action => action.mitigates.includes(risk.id)).length === 0) {

          collector.add({
            id: `M4:action:confirm-fix:${key}`,
            type: 'investigation',
            title: `Check that the fix for ${key} still holds`,
            description: risk.recommendation || `Review how ${key} was resolved and confirm ${change.key} does not undo it.`,
            steps: [
              `Read how ${key} was resolved${match.fixStatement ? `: ${clip(match.fixStatement, 160)}` : '.'}`,
              `Confirm ${change.key} keeps that fix in place.`
            ],
            completionCriteria: `It is confirmed that ${change.key} keeps the fix for ${key}.`,
            expectedEvidence: 'Review note or test covering the earlier failure.',
            basis: risk.relationship === 'INFERRED' ? 'inferred' : 'explicit',
            historicalBasis: [key],
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        break;

      }

      case 'fix-regression': {

        collector.add({
          id: `M4:action:root-cause-review:${risk.laterKey}`,
          type: 'root-cause-review',
          title: `Find out why ${risk.laterKey} came back after the fix for ${risk.earlierKey}`,
          description: risk.description || `The fix for ${risk.earlierKey} did not hold.`,
          steps: [
            `Compare the root causes of ${risk.earlierKey} and ${risk.laterKey}.`,
            `Identify what the fix for ${risk.earlierKey} missed.`,
            `Make sure the plan for ${change.key} covers that gap, not only the original fix.`
          ],
          completionCriteria: `The reason ${risk.laterKey} recurred is written down and addressed in the plan.`,
          expectedEvidence: 'Root-cause note and the plan item that covers the gap.',
          basis: 'history',
          historicalBasis: [risk.earlierKey, risk.laterKey],
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          cautions: ['Recurrence is inferred from dates and shared failure mechanisms.'],
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'postmortem': {

        const lessons = (data.documentedPreventionActions || []).filter(action =>
          String(action.sourceId) === String(risk.documentId) && action.appliesToChange
        );

        for (const lesson of lessons) {

          if (lessonActions >= LIMITS.maxLessonActions && !collector.has(`M4:action:lesson:${slug(lesson.id)}`)) break;

          if (!collector.has(`M4:action:lesson:${slug(lesson.id)}`)) lessonActions += 1;

          collector.add({
            id: `M4:action:lesson:${slug(lesson.id)}`,
            type: 'lesson',
            title: `Apply the lesson: "${clip(lesson.text, 110)}"`,
            description: `Written in the postmortem "${clip(lesson.sourceTitle || 'Postmortem', 80)}".`,
            steps: [
              `Check whether ${change.key} already follows this lesson.`,
              'If not, add the work needed to the plan.'
            ],
            completionCriteria: `${change.key} follows the lesson, or a recorded reason explains why it does not apply.`,
            expectedEvidence: 'Plan item or review note referencing the lesson.',
            mechanisms: lesson.mechanisms || [],
            basis: 'history',
            quotedLesson: lesson.text,
            evidenceRefs: unique([...(lesson.evidenceRefs || []), ...risk.evidenceRefs]),
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        if (collector.list().filter(action => action.mitigates.includes(risk.id)).length === 0) {

          const title = risk.postmortem?.title || risk.title.replace(/^Relevant postmortem:\s*/, '');

          collector.add({
            id: `M4:action:read-postmortem:${slug(risk.documentId)}`,
            type: 'investigation',
            title: `Read the postmortem "${clip(title, 90)}" before release`,
            description: risk.description || 'This postmortem is relevant to the change.',
            steps: [
              'Read the root cause and the action items.',
              `Add any action item that applies to ${change.key} to the plan.`
            ],
            completionCriteria: 'The postmortem has been reviewed against the change.',
            expectedEvidence: 'Review note on the change.',
            basis: 'history',
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            link: risk.postmortem?.webUrl || null,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        break;

      }

      case 'similar-history': {

        for (const id of risk.preventionCheckIds || []) {
          testActionFor(checksById.get(id), risk.id);
        }

        if (collector.list().filter(action => action.mitigates.includes(risk.id)).length === 0) {

          collector.add({
            id: `M4:action:review-history:${risk.issueKey}`,
            type: 'investigation',
            title: `Review ${risk.issueKey} for what went wrong`,
            description: risk.description || `${risk.issueKey} is similar to this change.`,
            steps: [
              `Read ${risk.issueKey} and how it ended.`,
              `Note anything ${change.key} should avoid.`
            ],
            completionCriteria: `${risk.issueKey} has been reviewed against the change.`,
            expectedEvidence: 'Review note on the change.',
            basis: 'inferred',
            historicalBasis: [risk.issueKey],
            evidenceRefs: risk.evidenceRefs,
            entityIds: risk.entityIds,
            status: STATUS.PROPOSED,
            owner: owners.forChange(),
            mitigates: [risk.id]
          });

        }

        break;

      }

      case 'downstream': {

        const key = risk.issueKey;

        collector.add({
          id: `M4:action:coordinate:${key}`,
          type: 'coordination',
          title: `Agree the rollout with the owner of ${key}`,
          description: risk.description || `${key} depends on ${change.key}.`,
          steps: [
            `Tell the owner of ${key} what ${change.key} changes and when it will ship.`,
            `Confirm ${key} still works with the new behaviour, or agree the order of the two changes.`
          ],
          completionCriteria: `The owner of ${key} has acknowledged the change and the release order is agreed.`,
          expectedEvidence: `Comment or decision recorded on ${key} or ${change.key}.`,
          basis: risk.relationship === 'INFERRED' ? 'inferred' : 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          stakeholders: owners.forIssue(key) ? [owners.forIssue(key)] : [],
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'open-related-bug': {

        const key = risk.issueKey;

        collector.add({
          id: `M4:action:triage:${key}`,
          type: 'investigation',
          title: `Triage ${key} before release`,
          description: risk.description || `${key} is open and related to ${change.key}.`,
          steps: [
            risk.recommendation || `Check whether ${key} is caused or made worse by ${change.key}.`,
            `Fix it first, or record why ${change.key} can ship with it open.`
          ],
          completionCriteria: `${key} is resolved, or a decision explains why the change can ship first.`,
          expectedEvidence: `${key} status or a decision comment.`,
          basis: risk.relationship === 'INFERRED' ? 'inferred' : 'explicit',
          historicalBasis: [key],
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          status: STATUS.PROPOSED,
          owner: owners.forIssue(key) || owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'governance': {

        collector.add({
          id: `M4:action:governance:${slug(risk.sourceFindingId)}`,
          type: 'governance',
          title: risk.recommendation
            ? clip(risk.recommendation, 120)
            : `Close the governance gap: ${clip(risk.title, 100)}`,
          description: risk.description || risk.title,
          steps: [risk.recommendation || `Complete: ${risk.title}.`],
          completionCriteria: risk.completionCriteria || `${risk.title} is satisfied and recorded.`,
          expectedEvidence: risk.completionCriteria || 'Recorded approval, review or document revision.',
          basis: 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: risk.entityIds,
          status: STATUS.PROPOSED,
          owner: typeof risk.owner === 'object' && risk.owner?.accountId
            ? { accountId: risk.owner.accountId, displayName: risk.owner.displayName || null, basis: 'Named by Change Governance' }
            : owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'code-risk': {

        const target = risk.filePath ? ` in ${risk.filePath}` : '';
        const symbols = risk.targetSymbols || [];

        collector.add({
          id: `M4:action:code-risk:${slug(risk.codeRuleId || 'rule')}:${slug(risk.filePath || risk.id)}`,
          type: 'safeguard',
          title: `Mitigate code risk: ${clip(risk.title || 'review changed code', 110)}`,
          description: `${risk.description || risk.title || 'Changed code needs review.'}${target ? ` Target file: ${clip(target.trim(), 180)}.` : ''} This is a deterministic heuristic finding, not a confirmed defect.`,
          steps: [
            risk.recommendation || 'Review the changed code and add appropriate safeguards.',
            symbols.length > 0
              ? `Review changed symbol(s): ${symbols.join(', ')}.`
              : null,
            `Add or run verification (tests, security review or migration check) for ${risk.filePath || 'the changed code'}.`
          ].filter(Boolean),
          completionCriteria: risk.recommendation
            ? `The risk is addressed: ${clip(risk.recommendation, 240)} Verification evidence is recorded.`
            : `The changed code is reviewed and verified against: ${clip(risk.title || risk.codeRuleId, 240)}.`,
          expectedEvidence: 'Test results, security review or migration/rollback evidence covering the changed code.',
          basis: 'code-analysis',
          evidenceRefs: risk.evidenceRefs || [],
          entityIds: risk.entityIds || [],
          cautions: unique([
            ...(risk.limitations || []),
            'Code analysis is heuristic and does not execute the code.'
          ]),
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      case 'evidence-gap': {

        const area = risk.source === 'M1'
          ? 'blast radius'
          : risk.source === 'M2'
            ? 'incident history'
            : risk.source === 'M0'
              ? 'Bitbucket code intelligence'
              : 'governance';

        collector.add({
          id: `M4:action:evidence-gap:${slug(risk.id.replace(/^M4:risk:evidence-gap:/, ''))}`,
          type: 'evidence-gap',
          title: `Check the missing ${area} information manually`,
          description: `${risk.description || 'Some sources could not be checked.'} Missing information is not evidence that there is no risk.`,
          steps: [
            ...(risk.gaps || []).slice(0, 3).map(gap => `Gap: ${clip(gap, 180)}`),
            'Check the missing source by hand, or refresh the analysis once it is available.'
          ],
          completionCriteria: `The missing ${area} information has been checked and any new risk added to the plan.`,
          expectedEvidence: 'A note on what was checked, or a refreshed analysis without the gap.',
          basis: 'explicit',
          evidenceRefs: risk.evidenceRefs,
          entityIds: [],
          status: STATUS.PROPOSED,
          owner: owners.forChange(),
          mitigates: [risk.id]
        });

        break;

      }

      default:
        break;

    }


    // Every risk needs at least one action.

    const after = collector.list().filter(action => action.mitigates.includes(risk.id)).length;

    if (after === before && after === 0 && !containmentCovered.has(risk.id)) {

      collector.add({
        id: `M4:action:review:${slug(risk.id)}`,
        type: 'investigation',
        title: `Review: ${clip(risk.title, 110)}`,
        description: risk.description || 'Identified by upstream analysis.',
        steps: [risk.recommendation || 'Review this risk and decide how to mitigate it.'],
        completionCriteria: 'The risk is reviewed and a mitigation or an accepted-risk decision is recorded.',
        expectedEvidence: 'Review note on the change.',
        basis: 'explicit',
        evidenceRefs: risk.evidenceRefs,
        entityIds: risk.entityIds,
        status: STATUS.PROPOSED,
        owner: owners.forChange(),
        mitigates: [risk.id]
      });

    }

  }


  // Mechanisms M2 flags without a risk of their own (for example a
  // mechanism the fix strategy leaves uncovered) still need a fix action.

  for (const mechanism of fixCoverage.uncoveredMechanisms) {

    const riskIds = risks
      .filter(risk => risk.mechanism === mechanism)
      .map(risk => risk.id);

    if (riskIds.length === 0) continue;

    const safeguard = safeguardAction(
      mechanism,
      change,
      owners,
      (recordKeysByMechanism.get(mechanism) || []).slice(0, 3)
    );

    if (safeguard) collector.add({ ...safeguard, mitigates: riskIds });

  }


  addContainmentActions({ collector, risks, m1, m2, change, owners });


  return collector.list().slice(0, LIMITS.maxActions);

}


/**
 * Staged rollout, rollback and monitoring. These limit the damage if the
 * change misbehaves. They are added when the blast radius or historical
 * risk is high, and monitoring whenever services are in the blast radius.
 */
function addContainmentActions({ collector, risks, m1, m2, change, owners }) {

  const impact = m1?.summary?.impactSeverity;

  const criticalServices = m1?.summary?.services?.critical || 0;

  const historicalRisk = m2?.summary?.overallRisk;

  const severe = severity => severity === 'critical' || severity === 'high';

  const highImpact =
    severe(impact) ||
    criticalServices > 0 ||
    severe(historicalRisk) ||
    risks.some(risk => risk.severity === 'critical');


  const serviceRisks = risks.filter(risk =>
    risk.category === 'service' &&
    risk.service?.classification !== 'potential'
  );

  const containedRisks = risks.filter(risk =>
    (risk.category === 'service' && risk.service?.classification !== 'potential') ||
    (['recurring-failure', 'historical-failure', 'unverified-safeguard', 'fix-regression'].includes(risk.category) && severe(risk.severity))
  );


  if (highImpact && containedRisks.length > 0) {

    const reasons = [
      severe(impact) ? `blast radius impact is ${impact}` : null,
      criticalServices > 0 ? `${criticalServices} tier-1 service(s) are affected` : null,
      severe(historicalRisk) ? `historical risk is ${historicalRisk}` : null
    ].filter(Boolean);

    const playbook = CONTAINMENT_PLAYBOOK.stagedRollout;

    collector.add({
      id: 'M4:action:rollout:staged',
      type: 'rollout',
      title: playbook.title,
      description: `Limits the damage if ${change.key} misbehaves${reasons.length > 0 ? `: ${reasons.join(', ')}` : ''}. It contains the risk; it does not remove the cause.`,
      steps: playbook.steps,
      completionCriteria: playbook.completionCriteria,
      expectedEvidence: playbook.expectedEvidence,
      basis: 'containment',
      evidenceRefs: unique(containedRisks.flatMap(risk => risk.evidenceRefs || [])).slice(0, 12),
      entityIds: unique(containedRisks.flatMap(risk => risk.entityIds || [])),
      status: STATUS.PROPOSED,
      owner: owners.forChange(),
      mitigates: containedRisks.map(risk => risk.id)
    });

    const rollback = CONTAINMENT_PLAYBOOK.rollback;

    collector.add({
      id: 'M4:action:rollout:rollback',
      type: 'rollout',
      title: rollback.title,
      description: `If ${change.key} causes a failure, a rehearsed rollback shortens the outage.`,
      steps: rollback.steps,
      completionCriteria: rollback.completionCriteria,
      expectedEvidence: rollback.expectedEvidence,
      basis: 'containment',
      evidenceRefs: [],
      entityIds: [],
      status: STATUS.PROPOSED,
      owner: owners.forChange(),
      mitigates: containedRisks.map(risk => risk.id)
    });

  }


  if (serviceRisks.length > 0) {

    const names = serviceRisks
      .map(risk => risk.service?.name)
      .filter(Boolean)
      .slice(0, 3);

    const playbook = CONTAINMENT_PLAYBOOK.monitoring;

    collector.add({
      id: 'M4:action:monitoring:services',
      type: 'monitoring',
      title: names.length > 0
        ? `Monitor ${names.join(', ')} during rollout`
        : playbook.title,
      description: `${names.length > 0 ? names.join(', ') : 'Services'} ${names.length === 1 ? 'is' : 'are'} in the blast radius of ${change.key}. Watching ${names.length === 1 ? 'it' : 'them'} catches problems early.`,
      steps: playbook.steps,
      completionCriteria: playbook.completionCriteria,
      expectedEvidence: playbook.expectedEvidence,
      basis: 'containment',
      evidenceRefs: unique(serviceRisks.flatMap(risk => risk.evidenceRefs || [])),
      entityIds: unique(serviceRisks.flatMap(risk => risk.entityIds || [])),
      status: STATUS.PROPOSED,
      owner: owners.forChange(),
      mitigates: serviceRisks.map(risk => risk.id)
    });

  }

}
