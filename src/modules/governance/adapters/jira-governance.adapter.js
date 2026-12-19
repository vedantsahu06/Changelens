/**
 * Jira and Confluence access for M3, always as the requesting user.
 *
 * Every call uses api.asUser(), so Jira and Confluence apply that user's
 * own permissions: an issue or page the user cannot see is reported as
 * inaccessible, never read with app privileges. Responses are reduced to
 * the identifiers and metadata M3 needs; raw API errors are never passed
 * to callers (only status codes and safe messages).
 *
 * This adapter is the only M3 file that imports @forge/api. The domain
 * services receive it by injection, so they are testable without Forge.
 */

import { route } from '@forge/api';
import {
  jiraRequest,
  confluenceRequest
} from '../../../shared/utils/forge-request.js';


const PERMISSIONS = [
  'BROWSE_PROJECTS',
  'EDIT_ISSUES',
  'ADMINISTER_PROJECTS',
  'CREATE_ISSUES',
  'LINK_ISSUES'
];

const MAX_PAGE_CHECKS = 10;


async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}


export class JiraGovernanceAdapter {

  constructor({
    requestJira = null,
    requestConfluence = null
  } = {}) {
    this.requestJira = requestJira;
    this.requestConfluence = requestConfluence;
  }


  async sendJira(path, options = {}, { idempotent } = {}) {
    return jiraRequest({
      path,
      options,
      requester: this.requestJira,
      idempotent
    });
  }


  async sendConfluence(path, options = {}) {
    return confluenceRequest({
      path,
      options,
      requester: this.requestConfluence
    });
  }


  /**
   * The issue as the user sees it. Returns { ok: false, status } when it
   * is missing or inaccessible.
   */
  async getIssue(issueKey) {
    const response = await this.sendJira(
      route`/rest/api/3/issue/${issueKey}?fields=project,assignee,summary`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );

    if (!response.ok) return { ok: false, status: response.status };

    const body = await readJson(response);

    if (!body?.id || !body?.key || !body?.fields?.project?.id) {
      return { ok: false, status: 502 };
    }

    return {
      ok: true,
      issue: {
        id: String(body.id),
        key: body.key,
        projectId: String(body.fields.project.id),
        projectKey: body.fields.project.key || null,
        assigneeAccountId: body.fields.assignee?.accountId || null
      }
    };
  }


  /**
   * The user's permissions on the issue.
   */
  async getPermissions(issueKey) {
    const response = await this.sendJira(
      route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${PERMISSIONS.join(',')}`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );

    if (!response.ok) return null;

    const body = await readJson(response);

    return Object.fromEntries(
      PERMISSIONS.map(permission => [
        permission,
        body?.permissions?.[permission]?.havePermission === true
      ])
    );
  }


  /**
   * Issues the user can see, with status. Inaccessible or missing keys are
   * listed separately. `failed` is true when Jira could not be asked.
   */
  async fetchIssues(issueKeys) {
    const keys = [...new Set(issueKeys)].slice(0, 100);

    if (keys.length === 0) return { issues: new Map(), inaccessible: [], failed: false };

    try {
      const response = await this.sendJira(route`/rest/api/3/issue/bulkfetch`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueIdsOrKeys: keys, fields: ['status'] })
      }, { idempotent: true });

      if (!response.ok) return { issues: new Map(), inaccessible: [], failed: true };

      const body = await readJson(response);
      const issues = new Map();

      for (const issue of body?.issues || []) {
        if (!issue?.key) continue;

        issues.set(issue.key, {
          id: String(issue.id),
          key: issue.key,
          status: issue.fields?.status?.name || null,
          statusCategory: issue.fields?.status?.statusCategory?.key || null
        });
      }

      return {
        issues,
        inaccessible: keys.filter(key => !issues.has(key)),
        failed: false
      };
    } catch {
      return { issues: new Map(), inaccessible: [], failed: true };
    }
  }


  /**
   * Confluence pages the user can see. Inaccessible pages are listed
   * separately; `failed` lists pages that could not be checked.
   */
  async fetchPages(pageIds) {
    const ids = [...new Set(pageIds.map(String))].slice(0, MAX_PAGE_CHECKS);

    const pages = new Map();
    const inaccessible = [];
    const failed = [];

    await Promise.all(ids.map(async id => {
      try {
        const response = await this.sendConfluence(
          route`/wiki/api/v2/pages/${id}`,
          { method: 'GET', headers: { Accept: 'application/json' } }
        );

        if (response.status === 401 || response.status === 403 || response.status === 404) {
          inaccessible.push(id);
          return;
        }

        if (!response.ok) {
          failed.push(id);
          return;
        }

        const body = await readJson(response);

        pages.set(id, {
          id,
          title: body?.title || null,
          version: body?.version?.number ?? null,
          updatedAt: body?.version?.createdAt || null
        });
      } catch {
        failed.push(id);
      }
    }));

    return { pages, inaccessible, failed };
  }


  /**
   * An issue carrying the idempotency label, if one exists.
   */
  async findIssueByLabel(label) {
    const response = await this.sendJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql: `labels = "${label}"`,
        fields: ['summary'],
        maxResults: 1
      })
    }, { idempotent: true });

    if (!response.ok) {
      throw new Error(`Jira search failed (${response.status}).`);
    }

    const body = await readJson(response);
    const issue = body?.issues?.[0];

    return issue?.key ? { id: String(issue.id), key: issue.key } : null;
  }


  /**
   * Issue types the user can create in the project.
   */
  async getCreatableIssueTypes(projectId) {
    const response = await this.sendJira(
      route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );

    if (!response.ok) return [];

    const body = await readJson(response);

    return (body?.issueTypes || body?.values || [])
      .filter(type => type?.id)
      .map(type => ({ id: String(type.id), name: type.name || '', subtask: type.subtask === true }));
  }


  async createIssue(fields) {
    const response = await this.sendJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    });

    if (!response.ok) return { ok: false, status: response.status };

    const body = await readJson(response);

    if (!body?.id || !body?.key) return { ok: false, status: 502 };

    return { ok: true, id: String(body.id), key: body.key };
  }


  async getIssueLinkTypes() {
    const response = await this.sendJira(route`/rest/api/3/issueLinkType`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });

    if (!response.ok) return [];

    const body = await readJson(response);

    return (body?.issueLinkTypes || []).map(type => ({ id: String(type.id), name: type.name || '' }));
  }


  async createIssueLink({ typeName, inwardIssueKey, outwardIssueKey }) {
    const response = await this.sendJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: { name: typeName },
        inwardIssue: { key: inwardIssueKey },
        outwardIssue: { key: outwardIssueKey }
      })
    });

    return { ok: response.ok, status: response.status };
  }
}
