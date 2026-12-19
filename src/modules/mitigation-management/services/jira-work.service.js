/**
 * Jira access for S1 — Mitigation Management.
 *
 * Every call runs as the current user (asUser), so Jira itself enforces
 * who may browse, create, assign and link issues; S1 additionally checks
 * the user's permissions first so it can explain a refusal before trying.
 *
 * Only the Jira REST APIs below are used:
 *   GET  /rest/api/3/mypermissions                    permission check
 *   GET  /rest/api/3/issue/{key}                      the change / a linked issue
 *   GET  /rest/api/3/issue/createmeta/{project}/issuetypes[/{id}]
 *                                                     which type and fields to use
 *   POST /rest/api/3/issue                            create the work
 *   GET  /rest/api/3/issueLinkType, POST /rest/api/3/issueLink
 *                                                     link a task to the change
 *   POST /rest/api/3/issue/bulkfetch                  live status of tracked work
 *   GET  /rest/api/3/search/jql                       find work an earlier
 *                                                     interrupted request created
 *   GET  /rest/api/3/user/assignable/search           owner picker
 *
 * Issue keys and account IDs are validated before they are placed in a
 * path or a JQL query, so record content cannot change a request.
 */

import { route } from '@forge/api';

import { createHash } from 'node:crypto';

import { jiraRequest } from '../../../shared/utils/forge-request.js';

import { JIRA_WORK, LIMITS } from '../config/mitigation.config.js';


export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;


export class JiraWorkError extends Error {

  constructor(code, message, status = null) {

    super(message);

    this.name = 'JiraWorkError';

    this.code = code;

    this.status = status;

  }

}


/**
 * Label that identifies the Jira work created for one action of one
 * change. It is deterministic, so a retried request can find work that an
 * interrupted request already created instead of creating it again.
 */
export function idempotencyLabel(changeKey, actionId) {

  return `changelens-${createHash('sha256')
    .update(`${changeKey}|${actionId}`)
    .digest('hex')
    .slice(0, 12)}`;

}


export function workStatusOf(issue) {

  const category = issue?.fields?.status?.statusCategory?.key;

  if (category === 'done') return 'done';

  if (category === 'indeterminate') return 'in-progress';

  if (category === 'new') return 'todo';

  return 'todo';

}


// ---------------------------------------------------------------------
// Atlassian Document Format description of the created work
// ---------------------------------------------------------------------

function text(value, marks) {

  return marks ? { type: 'text', text: value, marks } : { type: 'text', text: value };

}


function paragraph(...content) {

  return { type: 'paragraph', content: content.filter(Boolean) };

}


function heading(value) {

  return { type: 'heading', attrs: { level: 4 }, content: [text(value)] };

}


function bullets(values) {

  return {
    type: 'bulletList',
    content: values.map(value => ({ type: 'listItem', content: [paragraph(text(value))] }))
  };

}


export function buildWorkDescription({ changeKey, item, planId }) {

  const content = [
    paragraph(
      text('Mitigation action from the ChangeLens plan approved for '),
      text(changeKey, [{ type: 'strong' }]),
      text('. Completing this work does not by itself prove the risk is resolved; the outcome is verified before release.')
    )
  ];

  if (item.description) {
    content.push(paragraph(text(item.description)));
  }

  if (item.riskTitles?.length) {
    content.push(heading('Why'), bullets(item.riskTitles));
  }

  if (item.steps?.length) {
    content.push(heading('Steps'), bullets(item.steps));
  }

  content.push(heading('Done when'), paragraph(text(item.completionCriteria || 'The owner records how the risk was mitigated.')));

  if (item.expectedEvidence) {
    content.push(heading('Evidence to attach'), paragraph(text(item.expectedEvidence)));
  }

  content.push(paragraph(text(`Plan ${planId} · action ${item.actionId}`, [{ type: 'em' }])));

  return { type: 'doc', version: 1, content };

}


// ---------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------

export class JiraWorkClient {

  constructor({
    requestJira = null
  } = {}) {

    this.requestJira = requestJira;

  }


  async call(path, { method = 'GET', body, idempotent } = {}) {

    const response = await jiraRequest({
      path,
      requester: this.requestJira,
      idempotent,
      options: {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      }
    });

    if (response.status === 204) return { ok: true, status: 204, body: null };

    let parsed = null;

    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    return { ok: response.ok, status: response.status, body: parsed };

  }


  static errorMessage(body, fallback) {

    const messages = [
      ...(body?.errorMessages || []),
      ...Object.entries(body?.errors || {}).map(([field, message]) => `${field}: ${message}`)
    ].filter(Boolean);

    return messages.length > 0 ? messages.join('; ').slice(0, 300) : fallback;

  }


  async getPermissions(issueKey) {

    const keys = ['BROWSE_PROJECTS', 'EDIT_ISSUES', 'CREATE_ISSUES', 'ASSIGN_ISSUES', 'LINK_ISSUES'];

    const response = await this.call(
      route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${keys.join(',')}`
    );

    if (!response.ok) {
      throw new JiraWorkError('PERMISSIONS_UNAVAILABLE', 'Your Jira permissions for this issue could not be read.', response.status);
    }

    const has = key => response.body?.permissions?.[key]?.havePermission === true;

    return {
      browse: has('BROWSE_PROJECTS'),
      edit: has('EDIT_ISSUES'),
      create: has('CREATE_ISSUES'),
      assign: has('ASSIGN_ISSUES'),
      link: has('LINK_ISSUES')
    };

  }


  /**
   * The current user's display name (recorded with a verification).
   */
  async getMyself() {

    const response = await this.call(route`/rest/api/3/myself`);

    if (!response.ok) return null;

    return {
      accountId: response.body?.accountId || null,
      displayName: response.body?.displayName || null
    };

  }


  async getIssue(issueKey, fields = 'summary,project,issuetype,status') {

    const response = await this.call(route`/rest/api/3/issue/${issueKey}?fields=${fields}`);

    if (response.status === 404 || response.status === 403) {
      throw new JiraWorkError('ISSUE_NOT_FOUND', `${issueKey} does not exist or you cannot see it.`, response.status);
    }

    if (!response.ok) {
      throw new JiraWorkError('JIRA_UNAVAILABLE', `${issueKey} could not be read.`, response.status);
    }

    const fieldsOf = response.body?.fields || {};

    return {
      id: response.body?.id || null,
      key: response.body?.key || issueKey,
      summary: fieldsOf.summary || null,
      projectId: fieldsOf.project?.id || null,
      projectKey: fieldsOf.project?.key || null,
      isSubtask: Boolean(fieldsOf.issuetype?.subtask),
      status: fieldsOf.status?.name || null,
      workStatus: workStatusOf(response.body)
    };

  }


  /**
   * Chooses the issue type for mitigation work and reads which optional
   * fields its create screen accepts. Prefers a subtask of the change;
   * falls back to a task linked to the change.
   */
  async resolveWorkType(change) {

    const project = change.projectId || change.projectKey;

    const typesResponse = await this.call(
      route`/rest/api/3/issue/createmeta/${project}/issuetypes?maxResults=50`
    );

    if (!typesResponse.ok) {
      throw new JiraWorkError(
        'CREATE_META_UNAVAILABLE',
        JiraWorkClient.errorMessage(typesResponse.body, 'The issue types of this project could not be read.'),
        typesResponse.status
      );
    }

    const types = typesResponse.body?.issueTypes || typesResponse.body?.values || [];

    const subtaskType = change.isSubtask
      ? null
      : types.find(type => type.subtask && /sub-?task/i.test(type.name || '')) ||
        types.find(type => type.subtask);

    const taskType = types.find(type => !type.subtask && /^task$/i.test(type.name || '')) ||
      types.find(type => !type.subtask && (type.hierarchyLevel ?? 0) === 0 && !/epic|bug/i.test(type.name || ''));

    const chosen = subtaskType || taskType;

    if (!chosen) {
      throw new JiraWorkError('NO_WORK_TYPE', 'This project has no subtask or task issue type you can create.');
    }

    const fieldsResponse = await this.call(
      route`/rest/api/3/issue/createmeta/${project}/issuetypes/${chosen.id}?maxResults=200`
    );

    if (!fieldsResponse.ok) {
      throw new JiraWorkError(
        'CREATE_META_UNAVAILABLE',
        JiraWorkClient.errorMessage(fieldsResponse.body, 'The create screen of this project could not be read.'),
        fieldsResponse.status
      );
    }

    const fields = fieldsResponse.body?.fields || fieldsResponse.body?.values || [];

    const byId = new Map(fields.map(field => [field.fieldId || field.key, field]));

    // Required fields S1 cannot fill make creation impossible; say which.
    const handled = new Set(['project', 'issuetype', 'summary', 'parent', 'reporter', 'description', 'assignee', 'duedate', 'labels', 'priority']);

    const blocking = fields
      .filter(field => field.required && !field.hasDefaultValue && !handled.has(field.fieldId || field.key))
      .map(field => field.name || field.fieldId);

    if (blocking.length > 0) {
      throw new JiraWorkError(
        'REQUIRED_FIELDS',
        `The ${chosen.name} create screen requires fields ChangeLens cannot fill: ${blocking.slice(0, 4).join(', ')}. Create the work in Jira and link it instead.`
      );
    }

    return {
      issueTypeId: chosen.id,
      issueTypeName: chosen.name,
      kind: subtaskType ? 'subtask' : 'linked-task',
      fields: new Set(byId.keys()),
      priorities: (byId.get('priority')?.allowedValues || []).map(value => ({ id: value.id, name: value.name }))
    };

  }


  async findLinkType() {

    const response = await this.call(route`/rest/api/3/issueLinkType`);

    if (!response.ok) return null;

    const names = (response.body?.issueLinkTypes || []).map(type => type.name);

    for (const wanted of JIRA_WORK.linkTypes) {
      const match = names.find(name => name.toLowerCase() === wanted.toLowerCase());
      if (match) return match;
    }

    return null;

  }


  async createIssue(fields, properties = []) {

    const response = await this.call(route`/rest/api/3/issue`, {
      method: 'POST',
      body: { fields, ...(properties.length ? { properties } : {}) }
    });

    if (!response.ok || !response.body?.key) {
      throw new JiraWorkError(
        response.status === 403 ? 'CREATE_FORBIDDEN' : 'CREATE_FAILED',
        JiraWorkClient.errorMessage(response.body, 'Jira did not create the issue.'),
        response.status
      );
    }

    return { id: response.body.id, key: response.body.key };

  }


  async linkIssues(typeName, changeKey, workKey) {

    const response = await this.call(route`/rest/api/3/issueLink`, {
      method: 'POST',
      body: {
        type: { name: typeName },
        inwardIssue: { key: workKey },
        outwardIssue: { key: changeKey }
      }
    });

    return response.ok;

  }


  /**
   * Live status of tracked work. Issues the user cannot see (or that were
   * deleted) are reported in `missing`, never as done.
   */
  async fetchWork(keysOrIds) {

    const ids = [...new Set((keysOrIds || []).filter(Boolean).map(String))].slice(0, 100);

    if (ids.length === 0) return { issues: new Map(), missing: [] };

    const response = await this.call(route`/rest/api/3/issue/bulkfetch`, {
      method: 'POST',
      idempotent: true,
      body: {
        issueIdsOrKeys: ids,
        // resolution and attachments are read for S2 (Verification):
        // work closed as "Won't Do" is not a fix, and attachments on the
        // work are offered as proof.
        fields: ['summary', 'status', 'assignee', 'duedate', 'resolutiondate', 'resolution', 'attachment']
      }
    });

    if (!response.ok) {
      throw new JiraWorkError('JIRA_UNAVAILABLE', 'The status of the tracked work could not be read.', response.status);
    }

    const issues = new Map();

    for (const issue of response.body?.issues || []) {

      const fields = issue.fields || {};

      const entry = {
        id: issue.id,
        key: issue.key,
        summary: fields.summary || null,
        status: fields.status?.name || null,
        workStatus: workStatusOf(issue),
        assignee: fields.assignee?.accountId
          ? { accountId: fields.assignee.accountId, displayName: fields.assignee.displayName || null }
          : null,
        dueDate: fields.duedate || null,
        resolvedAt: fields.resolutiondate || null,
        resolution: fields.resolution?.name || null,
        attachments: (Array.isArray(fields.attachment) ? fields.attachment : [])
          .filter(file => file?.id)
          .slice(0, 25)
          .map(file => ({
            id: String(file.id),
            filename: file.filename || 'attachment',
            mimeType: file.mimeType || null,
            size: Number.isFinite(file.size) ? file.size : null,
            created: file.created || null,
            author: file.author?.displayName || null
          }))
      };

      issues.set(issue.key, entry);

      if (issue.id) issues.set(String(issue.id), entry);

    }

    const missing = ids.filter(id => !issues.has(id));

    return { issues, missing };

  }


  /**
   * Work that an earlier, interrupted request created for this change:
   * subtasks of the change and issues linked to it that carry a ChangeLens
   * idempotency label or the ChangeLens issue property.
   */
  async findExistingWork(changeKey) {

    if (!ISSUE_KEY_PATTERN.test(changeKey)) return [];

    const jql = `(parent = "${changeKey}" OR issue in linkedIssues("${changeKey}")) AND created >= -30d ORDER BY created DESC`;

    const response = await this.call(
      route`/rest/api/3/search/jql?jql=${jql}&fields=labels,summary,status&properties=${JIRA_WORK.propertyKey}&maxResults=100`
    );

    if (!response.ok) return [];

    return (response.body?.issues || []).map(issue => ({
      id: issue.id,
      key: issue.key,
      labels: issue.fields?.labels || [],
      actionId: issue.properties?.[JIRA_WORK.propertyKey]?.actionId || null,
      changeKey: issue.properties?.[JIRA_WORK.propertyKey]?.changeKey || null
    }));

  }


  async searchAssignableUsers(issueKey, query) {

    const term = typeof query === 'string' ? query.trim().slice(0, 60) : '';

    const response = await this.call(
      route`/rest/api/3/user/assignable/search?issueKey=${issueKey}&query=${term}&maxResults=${LIMITS.maxOwnerResults}`
    );

    if (!response.ok || !Array.isArray(response.body)) {
      throw new JiraWorkError('USERS_UNAVAILABLE', 'People who can be assigned could not be listed.', response.status);
    }

    return response.body
      .filter(user => user?.active !== false && ACCOUNT_ID_PATTERN.test(user?.accountId || '') && (user.accountType || 'atlassian') === 'atlassian')
      .map(user => ({ accountId: user.accountId, displayName: user.displayName || 'Unknown user' }));

  }

}
