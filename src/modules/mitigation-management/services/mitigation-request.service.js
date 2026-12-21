/**
 * Request handling for S1 — Mitigation Management actions.
 *
 * One resolver (`manageMitigationPlan`) with explicit operations. Every
 * operation is user-initiated (a button in the panel or a confirmed Rovo
 * action), runs as that user, and is checked before anything changes:
 *
 *   approve       Approve the plan M4 proposed, with the engineer's edits.
 *                 The plan is recomputed on the server and must be the one
 *                 the engineer reviewed (same M4 plan ID).
 *   update-item   Change owner, due date, definition of done, or drop /
 *                 restore an action (a drop needs a reason).
 *   add-actions   Add actions M4 proposed after approval.
 *   create-work   Create Jira work for planned actions that have none.
 *                 Idempotent: a lock prevents concurrent runs, and work an
 *                 interrupted run already created is found (idempotency
 *                 label / issue property) and reused instead of created
 *                 again. Already tracked actions are never created twice.
 *   link-work     Track an action with an existing Jira issue instead.
 *   unlink-work   Stop tracking an issue (the issue itself is untouched).
 *   rework-item   Reassess an action whose verification failed (S2):
 *                 stop tracking its current issue and create follow-up
 *                 work for it in one step (same idempotent creation).
 *   withdraw      Withdraw the approval (Jira issues are untouched).
 *   search-owners People who can be assigned on this issue.
 *
 * Identity and issue come from the Forge invocation context, never from
 * the payload. Every change states the plan revision it was made against;
 * a stale revision returns CONFLICT so nobody overwrites someone else.
 */

import {
  PlanError,
  buildApprovedPlan,
  amendPlan,
  updatePlanItem,
  attachWork,
  detachWork,
  validateDueDate
} from './plan-model.service.js';

import {
  JiraWorkError,
  ISSUE_KEY_PATTERN,
  idempotencyLabel,
  buildWorkDescription
} from './jira-work.service.js';

import {
  DECISIONS,
  JIRA_WORK,
  LIMITS
} from '../config/mitigation.config.js';


const OPERATIONS = new Set([
  'approve',
  'update-item',
  'add-actions',
  'create-work',
  'link-work',
  'unlink-work',
  'rework-item',
  'withdraw',
  'search-owners'
]);


function failure(code, message, extra = {}) {

  return { success: false, module: 'S1', error: { code, message }, ...extra };

}


function planView(record) {

  return record ? { planId: record.planId, revision: record.revision } : null;

}


async function mapLimit(items, limit, worker) {

  const results = new Array(items.length);

  let next = 0;

  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));

  return results;

}


function priorityFor(level, priorities) {

  for (const name of JIRA_WORK.priorityNames[level] || []) {
    const match = priorities.find(priority => (priority.name || '').toLowerCase() === name.toLowerCase());
    if (match) return { id: match.id };
  }

  return null;

}


export function createMitigationRequestHandler({
  planRepository,
  jiraClient,
  analyzeChange,
  now = () => Date.now(),
  logger = console
}) {

  if (!planRepository || !jiraClient || !analyzeChange) {
    throw new Error('Plan repository, Jira client and analysis are required.');
  }


  async function permissions(issueKey) {

    try {
      return await jiraClient.getPermissions(issueKey);
    } catch {
      return null;
    }

  }


  function conflict(current) {

    return failure(
      'CONFLICT',
      'Someone else changed the plan in the meantime. The latest version has been loaded; check it and try again.',
      { plan: planView(current) }
    );

  }


  async function loadForChange(issueKey, revision) {

    const record = await planRepository.get(issueKey);

    if (!record) {
      throw new PlanError('NO_APPROVED_PLAN', 'No mitigation plan has been approved for this change.');
    }

    if (revision !== undefined && revision !== record.revision) {
      return { conflict: conflict(record) };
    }

    return { record };

  }


  async function persist(issueKey, next, expectedRevision) {

    const saved = await planRepository.save(issueKey, next, expectedRevision);

    return saved.saved
      ? { success: true, module: 'S1', plan: planView(saved.record) }
      : conflict(saved.current);

  }


  async function currentRemediation(request) {

    const response = await analyzeChange({
      payload: request.payload?.snapshotId ? { snapshotId: request.payload.snapshotId } : {},
      context: request.context
    });

    const m4 = response?.remediation;

    if (!m4 || m4.module !== 'M4') {
      throw new PlanError(
        'REMEDIATION_UNAVAILABLE',
        response?.error?.message || 'The proposed plan could not be computed. Refresh the context and try again.'
      );
    }

    return m4;

  }


  // -------------------------------------------------------------------
  // Operations
  // -------------------------------------------------------------------

  async function approve(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to approve its mitigation plan.');
    }

    const existing = await planRepository.get(issueKey);

    if (existing) {
      return failure('PLAN_EXISTS', 'A mitigation plan is already approved for this change.', { plan: planView(existing) });
    }

    const m4 = await currentRemediation(request);

    const expected = request.payload?.expectedPlanId;

    if (typeof expected !== 'string' || expected !== m4.data?.mitigationPlan?.id) {
      return failure(
        'PLAN_CHANGED',
        'The proposed plan changed since you reviewed it (new context or completed work). Review the current plan and approve again.',
        { currentPlanId: m4.data?.mitigationPlan?.id || null }
      );
    }

    const record = buildApprovedPlan({
      m4,
      issueKey,
      edits: request.payload?.edits || {},
      actor: accountId,
      now: now()
    });

    return persist(issueKey, record, 0);

  }


  async function updateItem(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to change its mitigation plan.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    const next = updatePlanItem(record, {
      actionId: request.payload?.actionId,
      changes: request.payload?.changes || {},
      actor: accountId,
      now: now()
    });

    return persist(issueKey, next, record.revision);

  }


  async function addActions(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to change its mitigation plan.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    const m4 = await currentRemediation(request);

    const next = amendPlan(record, {
      m4,
      actionIds: request.payload?.actionIds,
      edits: request.payload?.edits || {},
      actor: accountId,
      now: now()
    });

    return persist(issueKey, next, record.revision);

  }


  async function linkWork(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to change its mitigation plan.');
    }

    const workKey = typeof request.payload?.issueKey === 'string'
      ? request.payload.issueKey.trim().toUpperCase()
      : '';

    if (!ISSUE_KEY_PATTERN.test(workKey)) {
      return failure('INVALID_ISSUE_KEY', 'Enter a Jira issue key such as PAY-123.');
    }

    if (workKey === issueKey) {
      return failure('INVALID_ISSUE_KEY', 'An action cannot be tracked by the change itself.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    const usedBy = record.items.find(item => item.work?.issueKey === workKey && item.actionId !== request.payload?.actionId);

    if (usedBy) {
      return failure('WORK_IN_USE', `${workKey} already tracks "${usedBy.title}".`);
    }

    const issue = await jiraClient.getIssue(workKey);

    const next = attachWork(record, {
      actionId: request.payload?.actionId,
      work: { issueKey: issue.key, issueId: issue.id, mode: 'linked', kind: 'existing' },
      actor: accountId,
      now: now()
    });

    return persist(issueKey, next, record.revision);

  }


  async function unlinkWork(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to change its mitigation plan.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    const next = detachWork(record, { actionId: request.payload?.actionId, actor: accountId, now: now() });

    return persist(issueKey, next, record.revision);

  }


  async function reworkItem(request, issueKey, accountId, access) {

    if (!access?.edit || !access?.create) {
      return failure('FORBIDDEN', 'You need permission to edit this issue and create issues in its project to create follow-up work.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    const actionId = request.payload?.actionId;

    const released = detachWork(record, { actionId, actor: accountId, now: now() });

    const saved = await planRepository.save(issueKey, released, record.revision);

    if (!saved.saved) return conflict(saved.current);

    const previousKey = record.items.find(item => item.actionId === actionId)?.work?.issueKey || null;

    const created = await createWork(
      { ...request, payload: { actionIds: [actionId], revision: saved.record.revision } },
      issueKey,
      accountId,
      access
    );

    return {
      ...created,
      released: previousKey,
      notes: [
        ...(previousKey ? [`${previousKey} is no longer tracked for this action; the issue itself was not changed.`] : []),
        ...(created.notes || [])
      ]
    };

  }


  async function withdraw(request, issueKey, accountId, access) {

    if (!access?.edit) {
      return failure('FORBIDDEN', 'You need permission to edit this issue to withdraw its mitigation plan.');
    }

    const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

    if (stale) return stale;

    await planRepository.remove(issueKey);

    logger.log?.('[ChangeLens S1] Plan withdrawn.', record.planId);

    return {
      success: true,
      module: 'S1',
      plan: null,
      untouchedWork: record.items.filter(item => item.work).map(item => item.work.issueKey)
    };

  }


  async function searchOwners(request, issueKey) {

    const users = await jiraClient.searchAssignableUsers(issueKey, request.payload?.query || '');

    return { success: true, module: 'S1', users };

  }


  /**
   * Creates Jira work for planned actions without work. See the file
   * header for the idempotency rules.
   */
  async function createWork(request, issueKey, accountId, access) {

    if (!access?.edit || !access?.create) {
      return failure('FORBIDDEN', 'You need permission to edit this issue and create issues in its project to create mitigation work.');
    }

    const token = await planRepository.acquireLock(issueKey);

    if (!token) {
      return failure('IN_PROGRESS', 'Mitigation work for this change is already being created. Wait a moment and refresh.');
    }

    try {

      const { record, conflict: stale } = await loadForChange(issueKey, request.payload?.revision);

      if (stale) return stale;

      const requested = Array.isArray(request.payload?.actionIds) && request.payload.actionIds.length > 0
        ? new Set(request.payload.actionIds)
        : null;

      const candidates = record.items.filter(item =>
        item.decision === DECISIONS.PLANNED &&
        !item.work &&
        (!requested || requested.has(item.actionId))
      );

      if (requested) {
        const unknown = [...requested].filter(id => !record.items.some(item => item.actionId === id));
        if (unknown.length > 0) {
          return failure('ACTION_NOT_IN_PLAN', 'Some of those actions are not part of the approved plan.');
        }
      }

      if (candidates.length === 0) {
        return { success: true, module: 'S1', plan: planView(record), created: [], reused: [], failed: [], notes: ['Every planned action is already tracked in Jira.'] };
      }

      const targets = candidates.slice(0, LIMITS.maxCreatePerRequest);

      const notes = [];

      if (candidates.length > targets.length) {
        notes.push(`${candidates.length - targets.length} more actions were left for the next request (at most ${LIMITS.maxCreatePerRequest} at a time).`);
      }

      const change = await jiraClient.getIssue(issueKey, 'summary,project,issuetype');


      // 1. Reuse work an interrupted earlier run already created.

      const existing = await jiraClient.findExistingWork(issueKey);

      const reused = [];

      const toCreate = [];

      for (const item of targets) {

        const label = idempotencyLabel(issueKey, item.actionId);

        const match = existing.find(issue =>
          issue.labels.includes(label) ||
          (issue.actionId === item.actionId && (!issue.changeKey || issue.changeKey === issueKey))
        );

        if (
          match &&
          !(item.releasedWork || []).includes(match.key) &&
          !record.items.some(other => other.work?.issueKey === match.key)
        ) {
          reused.push({ item, issue: match });
        } else {
          toCreate.push(item);
        }

      }


      // 2. Create the rest.

      const created = [];

      const failed = [];

      if (toCreate.length > 0) {

        const type = await jiraClient.resolveWorkType(change);

        const linkType = type.kind === 'linked-task' ? await jiraClient.findLinkType() : null;

        if (type.kind === 'linked-task' && !linkType) {
          notes.push('No suitable link type was found, so the new tasks are tracked by ChangeLens but not linked to the change in Jira.');
        }

        if (type.kind === 'linked-task') {
          notes.push(`${issueKey} cannot have subtasks here, so ${type.issueTypeName} issues were created and linked to it.`);
        }

        const results = await mapLimit(toCreate, LIMITS.createConcurrency, item => createOne(item).catch(error => ({
          item,
          error: error instanceof JiraWorkError || error instanceof PlanError
            ? error.message
            : 'Jira did not create the issue.'
        })));

        for (const result of results) {
          if (result.error) failed.push({ actionId: result.item.actionId, title: result.item.title, message: result.error });
          else created.push(result);
        }

        // Creates one issue. Failures are returned per item, so one
        // rejected issue never stops the others or loses created work.
        async function createOne(item) {

          const label = idempotencyLabel(issueKey, item.actionId);

          const required = {
            project: { id: change.projectId },
            issuetype: { id: type.issueTypeId },
            summary: `${JIRA_WORK.summaryPrefix}${item.title}`.slice(0, 255),
            description: buildWorkDescription({ changeKey: issueKey, item, planId: record.planId }),
            ...(type.kind === 'subtask' ? { parent: { key: issueKey } } : {})
          };

          const optional = {};

          if (type.fields.has('labels')) optional.labels = [JIRA_WORK.label, label];

          if (type.fields.has('assignee') && access.assign && item.owner?.accountId) {
            optional.assignee = { accountId: item.owner.accountId };
          }

          if (type.fields.has('duedate') && item.dueDate) {
            try { optional.duedate = validateDueDate(item.dueDate); } catch { /* skip */ }
          }

          if (type.fields.has('priority')) {
            const priority = priorityFor(item.priority, type.priorities);
            if (priority) optional.priority = priority;
          }

          const properties = [{
            key: JIRA_WORK.propertyKey,
            value: { changeKey: issueKey, actionId: item.actionId, planId: record.planId }
          }];

          let issue;

          const itemNotes = [];

          try {

            issue = await jiraClient.createIssue({ ...required, ...optional }, properties);

          } catch (error) {

            // A rejected optional value (for example an owner who cannot
            // be assigned in this project) must not block the work.
            if (error instanceof JiraWorkError && error.status === 400 && Object.keys(optional).length > 0) {

              try {
                issue = await jiraClient.createIssue({ ...required, ...(optional.labels ? { labels: optional.labels } : {}) }, properties);
                itemNotes.push(`Owner, due date or priority could not be set on ${issue.key}; set them in Jira (${error.message}).`);
              } catch (retryError) {
                if (retryError instanceof JiraWorkError && retryError.status === 400 && optional.labels) {
                  issue = await jiraClient.createIssue(required, properties);
                  itemNotes.push(`Only the summary and description could be set on ${issue.key}.`);
                } else {
                  throw retryError;
                }
              }

            } else {
              throw error;
            }

          }

          if (type.kind === 'linked-task' && linkType) {
            const linked = await jiraClient.linkIssues(linkType, issueKey, issue.key).catch(() => false);
            if (!linked) itemNotes.push(`${issue.key} could not be linked to ${issueKey}; it is still tracked here.`);
          }

          if (!optional.assignee && item.owner?.accountId) {
            itemNotes.push(access.assign
              ? `Assign ${issue.key} to ${item.owner.displayName || 'its owner'} in Jira (this create screen has no assignee).`
              : `You cannot assign issues in this project, so ${issue.key} is unassigned.`);
          }

          return { item, issue, kind: type.kind, notes: itemNotes };

        }

      }

      return await saveWork({ issueKey, accountId, record, reused, created, failed, notes });

    } finally {

      await planRepository.releaseLock(issueKey, token);

    }

  }


  async function saveWork({ issueKey, accountId, record, reused, created, failed, notes }) {

    const apply = base => {

      let next = base;

      for (const { item, issue } of reused) {
        if (next.items.find(entry => entry.actionId === item.actionId)?.work) continue;
        next = attachWork(next, {
          actionId: item.actionId,
          work: { issueKey: issue.key, issueId: issue.id, mode: 'created', kind: 'recovered' },
          actor: accountId,
          now: now()
        });
      }

      for (const { item, issue, kind } of created) {
        if (next.items.find(entry => entry.actionId === item.actionId)?.work) continue;
        next = attachWork(next, {
          actionId: item.actionId,
          work: { issueKey: issue.key, issueId: issue.id, mode: 'created', kind },
          actor: accountId,
          now: now()
        });
      }

      return next;

    };

    let saved = await planRepository.save(issueKey, apply(record), record.revision);

    // Someone edited the plan while Jira work was created: apply the new
    // work to their version instead of losing it (the Jira issues exist).
    if (!saved.saved && saved.current) {
      saved = await planRepository.save(issueKey, apply(saved.current), saved.current.revision);
    }

    if (!saved.saved) {
      logger.error?.('[ChangeLens S1] Created work could not be recorded; it will be recovered on the next run.');
      notes.push('The new issues were created but could not be recorded yet. Press Create again to attach them; nothing will be duplicated.');
    }

    return {
      success: true,
      module: 'S1',
      plan: planView(saved.saved ? saved.record : record),
      created: created.map(({ item, issue }) => ({ actionId: item.actionId, issueKey: issue.key })),
      reused: reused.map(({ item, issue }) => ({ actionId: item.actionId, issueKey: issue.key })),
      failed,
      notes: [...notes, ...created.flatMap(result => result.notes || [])]
    };

  }


  const HANDLERS = {
    approve,
    'update-item': updateItem,
    'add-actions': addActions,
    'create-work': createWork,
    'link-work': linkWork,
    'unlink-work': unlinkWork,
    'rework-item': reworkItem,
    withdraw,
    'search-owners': searchOwners
  };


  return async function handleMitigationRequest(request) {

    const issueKey = request?.context?.extension?.issue?.key;

    const accountId = request?.context?.accountId;

    const operation = request?.payload?.operation;

    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      return failure('ISSUE_CONTEXT_UNAVAILABLE', 'Jira issue context unavailable.');
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      return failure('AUTHENTICATION_REQUIRED', 'Authenticated account context unavailable.');
    }

    if (!OPERATIONS.has(operation)) {
      return failure('INVALID_OPERATION', 'Unknown mitigation plan operation.');
    }

    try {

      const access = operation === 'search-owners' ? null : await permissions(issueKey);

      if (operation !== 'search-owners' && !access) {
        return failure('PERMISSIONS_UNAVAILABLE', 'Your Jira permissions for this issue could not be checked, so nothing was changed.');
      }

      return await HANDLERS[operation](request, issueKey, accountId, access);

    } catch (error) {

      if (error instanceof PlanError || error instanceof JiraWorkError) {
        return failure(error.code, error.message, error.details ? { details: error.details } : {});
      }

      logger.error?.('[ChangeLens S1] Mitigation plan operation failed.', operation, error?.message);

      return failure('OPERATION_FAILED', 'The mitigation plan could not be updated. Nothing was lost; try again.');

    }

  };

}
