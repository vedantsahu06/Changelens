/**
 * Shared helpers for the S2 — Verification Engine tests: an approved plan
 * with Jira work, a scripted Jira and Confluence, and the combined
 * S1 + S2 workflow loader.
 */

import { MitigationPlanRepository } from '../../src/modules/mitigation-management/repositories/plan.repository.js';
import { createMitigationWorkflowLoader } from '../../src/modules/mitigation-management/services/workflow-loader.service.js';
import { buildApprovedPlan, attachWork } from '../../src/modules/mitigation-management/services/plan-model.service.js';
import { VerificationRepository } from '../../src/modules/verification/repositories/verification.repository.js';
import { createVerificationWorkflowLoader } from '../../src/modules/verification/services/workflow-loader.service.js';
import { createVerificationRequestHandler } from '../../src/modules/verification/services/verification-request.service.js';

import { baseAnalysis, memoryStorage, NOW } from './s1-fixture.mjs';


export const QUIET = { warn() {}, error() {}, log() {} };

export const CONTEXT = { accountId: 'user-1', extension: { issue: { key: 'PAY-10' } } };


/**
 * Scripted Jira: `issues` maps key -> live issue fields used by fetchWork.
 */
export function fakeJira({ issues = {}, permissions = { browse: true, edit: true, create: true, assign: true, link: true }, me = { accountId: 'user-1', displayName: 'Riley' } } = {}) {

  const state = { issues, fetches: 0 };

  return {
    state,
    async getPermissions() { return permissions; },
    async getMyself() { return me; },
    async fetchWork(keys) {
      state.fetches += 1;
      const map = new Map();
      for (const key of keys) {
        const issue = Object.values(state.issues).find(entry => entry.key === key || entry.id === String(key));
        if (!issue || issue.hidden) continue;
        map.set(issue.key, issue);
        if (issue.id) map.set(String(issue.id), issue);
      }
      return { issues: map, missing: keys.filter(key => !map.has(String(key))) };
    }
  };

}


export function fakeConfluence(pages = {}) {

  return {
    pages,
    async getPages(ids) {
      return new Map(ids.filter(id => pages[id]).map(id => [id, { id, ...pages[id] }]));
    }
  };

}


export function workIssue(key, id, overrides = {}) {

  return {
    id,
    key,
    summary: `Work ${key}`,
    status: 'Done',
    workStatus: 'done',
    assignee: { accountId: 'dev-7', displayName: 'Dev' },
    dueDate: null,
    resolvedAt: '2026-12-11T10:00:00.000Z',
    resolution: 'Done',
    attachments: [{ id: '9001', filename: 'retry-test-report.html', mimeType: 'text/html', size: 2048, created: '2026-12-11T09:00:00Z', author: 'Dev' }],
    ...overrides
  };

}


/**
 * An approved plan with the first `tracked` must-do actions tracked as
 * PAY-700, PAY-701, ...
 */
export async function setup({ tracked = 2, issueOverrides = {}, pages = {}, permissions, me } = {}) {

  const m4 = baseAnalysis().modules.M4;

  let record = { ...buildApprovedPlan({ m4, issueKey: 'PAY-10', actor: 'lead-1', now: NOW }), revision: 0 };

  const mustDo = record.items.filter(item => item.priority === 'P1' && item.phase === 'before-release');

  const chosen = (mustDo.length >= tracked ? mustDo : record.items).slice(0, tracked);

  const issues = {};

  chosen.forEach((item, index) => {
    const key = `PAY-${700 + index}`;
    record = attachWork(record, { actionId: item.actionId, work: { issueKey: key, issueId: String(700 + index), mode: 'created' }, actor: 'lead-1', now: NOW });
    issues[key] = workIssue(key, String(700 + index), issueOverrides[index] || {});
  });

  const storage = memoryStorage();

  const planRepository = new MitigationPlanRepository({ storage });

  await planRepository.save('PAY-10', record, 0);

  const verificationRepository = new VerificationRepository({ storage });

  const jira = fakeJira({ issues, ...(permissions ? { permissions } : {}), ...(me ? { me } : {}) });

  const confluence = fakeConfluence(pages);

  const loadMitigation = createMitigationWorkflowLoader({ planRepository, jiraClient: jira, logger: QUIET });

  const loadWorkflow = createVerificationWorkflowLoader({
    loadMitigation,
    verificationRepository,
    jiraClient: jira,
    confluenceClient: confluence,
    now: () => NOW,
    logger: QUIET
  });

  let clock = Date.parse('2026-12-12T09:00:00Z');

  const handle = createVerificationRequestHandler({
    verificationRepository,
    jiraClient: jira,
    confluenceClient: confluence,
    loadWorkflow,
    now: () => clock,
    logger: QUIET
  });

  return {
    storage,
    planRepository,
    verificationRepository,
    jira,
    confluence,
    loadWorkflow,
    actions: chosen.map(item => item.actionId),
    items: chosen,
    call: payload => handle({ payload, context: CONTEXT }),
    setClock: value => { clock = Date.parse(value); },
    async revision() { return (await verificationRepository.get('PAY-10'))?.revision ?? 0; },
    async analysis() { return baseAnalysis(pick(await loadWorkflow('PAY-10'))); }
  };

}


export function pick(state) {

  return state?.S1 ? { S1: state.S1, ...(state.S2 ? { S2: state.S2 } : {}) } : null;

}
