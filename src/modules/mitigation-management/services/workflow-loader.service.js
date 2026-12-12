/**
 * Loads the S1 workflow state for one change.
 *
 * Used by every request that analyses a change (panel and Rovo), so M4,
 * S1 and M5 all see the same approved plan and the same live Jira status:
 *
 *   1. The approved plan record (KVS, one per issue).
 *   2. The live status of the Jira work that tracks it, read as the
 *      current user (work the user cannot see is "unavailable", never
 *      done).
 *   3. The user's Jira permissions on the change, so the panel only
 *      offers what the user may do.
 *
 * Loading never fails an analysis: problems are returned as `warnings`
 * and the analysis continues without them.
 */

import { DECISIONS } from '../config/mitigation.config.js';


function workRef(item) {

  return item.work?.issueId || item.work?.issueKey || null;

}


export function buildTracking(record, liveWork) {

  if (!record) return null;

  const actions = {};

  const trackedKeys = [];

  for (const item of record.items || []) {

    const live = item.work ? liveWork.get(String(workRef(item))) || liveWork.get(item.work.issueKey) : null;

    const issueKey = live?.key || item.work?.issueKey || null;

    if (issueKey) trackedKeys.push(issueKey);

    if (item.work?.issueKey && item.work.issueKey !== issueKey) trackedKeys.push(item.work.issueKey);

    actions[item.actionId] = {
      decision: item.decision === DECISIONS.DROPPED ? 'dropped' : 'planned',
      issueKey,
      workStatus: item.work ? (live ? live.workStatus : 'unavailable') : null
    };

  }

  return { actions, trackedKeys: [...new Set(trackedKeys)] };

}


export function createMitigationWorkflowLoader({
  planRepository,
  jiraClient,
  now = () => Date.now(),
  logger = console
}) {

  return async function loadMitigationWorkflow(issueKey) {

    const warnings = [];

    let record = null;

    try {
      record = await planRepository.get(issueKey);
    } catch (error) {
      logger.warn?.('[ChangeLens S1] Plan record unavailable.', error?.message);
      warnings.push({ code: 'PLAN_STORAGE_UNAVAILABLE', message: 'The approved mitigation plan could not be loaded.' });
    }


    let liveWork = new Map();

    let missing = [];

    const refs = (record?.items || []).map(workRef).filter(Boolean);

    if (refs.length > 0) {

      try {
        const fetched = await jiraClient.fetchWork(refs);
        liveWork = fetched.issues;
        missing = fetched.missing;
      } catch (error) {
        logger.warn?.('[ChangeLens S1] Tracked work status unavailable.', error?.message);
        warnings.push({ code: 'WORK_STATUS_UNAVAILABLE', message: 'The status of the tracked Jira work could not be read, so none of it is counted as done.' });
      }

    }


    let access = { canApprove: false, canCreate: false, canAssign: false, canLink: false, checked: false };

    try {

      const permissions = await jiraClient.getPermissions(issueKey);

      access = {
        canApprove: permissions.edit,
        canCreate: permissions.edit && permissions.create,
        canAssign: permissions.assign,
        canLink: permissions.edit && permissions.link,
        checked: true
      };

    } catch (error) {
      logger.warn?.('[ChangeLens S1] Permissions unavailable.', error?.message);
    }


    const work = {};

    for (const item of record?.items || []) {

      if (!item.work) continue;

      const live = liveWork.get(String(workRef(item))) || liveWork.get(item.work.issueKey) || null;

      work[item.actionId] = live
        ? { ...live, visible: true }
        : { key: item.work.issueKey, visible: false, workStatus: 'unavailable' };

    }


    return {
      S1: record
        ? {
            record,
            work,
            missing,
            tracking: buildTracking(record, liveWork),
            now: new Date(now()).toISOString(),
            warnings
          }
        : null,
      access,
      warnings
    };

  };

}
