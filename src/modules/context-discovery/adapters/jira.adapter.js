
import { route } from '@forge/api';
import { extractText } from '../../../shared/utils/adf.js';
import { jiraRequest } from '../../../shared/utils/forge-request.js';

export class JiraContextAdapter {
  async collect(issueKey) {
    const fields = [
      'summary',
      'description',
      'issuetype',
      'status',
      'priority',
      'assignee',
      'reporter',
      'project',
      'labels',
      'components',
      'fixVersions',
      'versions',
      'issuelinks',
      'subtasks',
      'parent',
      'created',
      'updated',
      'resolution',
      'resolutiondate'
    ].join(',');

    // The issue and its comments are independent requests, so fetch them
    // concurrently. A comment failure degrades the context; it never blocks
    // the issue itself.
    const [response, comments] = await Promise.all([
      jiraRequest({
        path: route`/rest/api/3/issue/${issueKey}?fields=${fields}`,
        options: {
          headers: {
            Accept: 'application/json'
          }
        }
      }),

      this.getComments(issueKey).catch(error => ({
        status: 'failed',
        items: [],
        total: null,
        complete: false,
        error: error.message
      }))
    ]);

    if (!response.ok) {
      throw new Error(
        `Jira issue retrieval failed: ${response.status}`
      );
    }

    const issue = await response.json();
    const f = issue.fields;

    return {
      source: 'jira',
      retrievedAt: new Date().toISOString(),

      issue: {
        id: issue.id,
        key: issue.key,
        summary: f.summary,
        description: extractText(f.description).trim(),
        descriptionAdf: f.description ?? null,
        issueType: f.issuetype?.name ?? null,
        status: f.status?.name ?? null,
        priority: f.priority?.name ?? null,
        resolution: f.resolution?.name ?? null,
        createdAt: f.created,
        updatedAt: f.updated,
        resolvedAt: f.resolutiondate ?? null
      },

      project: {
        id: f.project?.id,
        key: f.project?.key,
        name: f.project?.name
      },

      people: {
        assignee: this.normalizeUser(f.assignee),
        reporter: this.normalizeUser(f.reporter)
      },

      labels: f.labels ?? [],

      components: (f.components ?? []).map(c => ({
        id: c.id,
        name: c.name
      })),

      releases: {
        fixVersions: (f.fixVersions ?? []).map(
          this.normalizeVersion
        ),
        affectedVersions: (f.versions ?? []).map(
          this.normalizeVersion
        )
      },

      relationships: {
        parent: f.parent
          ? this.normalizeIssueReference(f.parent)
          : null,

        subtasks: (f.subtasks ?? []).map(
          item => this.normalizeIssueReference(item)
        ),

        linkedIssues: (f.issuelinks ?? []).flatMap(link => {
          const target = link.outwardIssue || link.inwardIssue;

          if (!target) return [];

          const outward = Boolean(link.outwardIssue);

          return [{
            id: link.id,
            type: link.type?.name ?? null,
            relationship: outward
              ? link.type?.outward
              : link.type?.inward,
            direction: outward ? 'outward' : 'inward',
            target: this.normalizeIssueReference(target)
          }];
        })
      },

      comments,

unavailableFields: fields.split(',').filter(
  field =>
    field !== 'parent' &&
    !Object.prototype.hasOwnProperty.call(f, field)
)
    };
  }


async collectDependency(issueKey) {
  const fields = [
    'summary',
    'description',
    'issuetype',
    'status',
    'priority',
    'assignee',
    'project',
    'labels',
    'components',
    'issuelinks',
    'resolution',
    'created',
    'updated',
    'resolutiondate'
  ].join(',');

  const response = await jiraRequest({
    path: route`/rest/api/3/issue/${issueKey}?fields=${fields}`,
    options: {
      headers: {
        Accept: 'application/json'
      }
    }
  });

  if (!response.ok) {
    throw new Error(
      `Unable to retrieve ${issueKey}: ${response.status}`
    );
  }

  const result = await response.json();
  const f = result.fields;

  return {
    id: result.id,
    key: result.key,
    summary: f.summary,

    description: extractText(f.description).trim(),

    issueType: f.issuetype?.name ?? null,
    status: f.status?.name ?? null,
    statusCategory: f.status?.statusCategory?.key ?? null,
    priority: f.priority?.name ?? null,
    resolution: f.resolution?.name ?? null,

    assignee: this.normalizeUser(f.assignee),

    project: {
      id: f.project?.id,
      key: f.project?.key,
      name: f.project?.name
    },

    labels: f.labels ?? [],

    components: (f.components ?? []).map(component => ({
      id: component.id,
      name: component.name
    })),

    createdAt: f.created,
    updatedAt: f.updated,
    resolvedAt: f.resolutiondate ?? null,

    linksAvailable: Array.isArray(f.issuelinks),

    linkedIssues: (f.issuelinks ?? []).flatMap(link => {
      const target =
        link.outwardIssue || link.inwardIssue;

      if (!target) return [];

      const outward = Boolean(link.outwardIssue);

      return [{
        id: link.id,
        type: link.type?.name ?? null,

        relationship: outward
          ? link.type?.outward
          : link.type?.inward,

        direction: outward
          ? 'outward'
          : 'inward',

        target: this.normalizeIssueReference(target)
      }];
    })
  };
}


  normalizeUser(user) {
    if (!user) return null;

    return {
      accountId: user.accountId,
      displayName: user.displayName,
      active: user.active
    };
  }

  normalizeVersion(version) {
    return {
      id: version.id,
      name: version.name,
      released: version.released,
      archived: version.archived,
      releaseDate: version.releaseDate ?? null
    };
  }

  normalizeIssueReference(issue) {
    return {
      id: issue.id,
      key: issue.key,
      summary: issue.fields?.summary ?? null,
      status: issue.fields?.status?.name ?? null,
      issueType: issue.fields?.issuetype?.name ?? null,
      priority: issue.fields?.priority?.name ?? null
    };
  }

  async getComments(issueKey) {
    const response = await jiraRequest({
      path: route`/rest/api/3/issue/${issueKey}/comment?startAt=0&maxResults=50&orderBy=-created`,
      options: {
        headers: {
          Accept: 'application/json'
        }
      }
    });

    if (!response.ok) {
      throw new Error(
        `Comment retrieval failed: ${response.status}`
      );
    }

    const data = await response.json();

    const items = (data.comments ?? []).map(comment => ({
      id: comment.id,
      author: this.normalizeUser(comment.author),
      body: extractText(comment.body).trim(),
      createdAt: comment.created,
      updatedAt: comment.updated
    }));

    return {
      status: 'collected',
      items,
      total: data.total,
      complete: items.length >= data.total
    };
  }
}
