import { route } from '@forge/api';
import { jiraRequest } from '../../shared/utils/forge-request.js';


export class RovoAuthorizationService {

  constructor({
    requestJira = null
  } = {}) {

    this.requestJira = requestJira;

  }


  normalizeIssueKey(value) {

    if (typeof value !== 'string') {
      return null;
    }

    const issueKey =
      value.trim().toUpperCase();

    if (
      !/^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/
        .test(issueKey)
    ) {
      return null;
    }

    return issueKey;

  }


  async authorizeIssue(issueKey, context) {

    // Only trust the Forge invocation principal.

    const accountId =
      context?.principal?.accountId ||
      context?.accountId;


    if (
      typeof accountId !== 'string' ||
      !accountId.trim()
    ) {

      return {

        authorized: false,

        code: 'AUTHENTICATION_REQUIRED',

        message:
          'An authenticated user context is required.'

      };

    }


    const normalizedKey =
      this.normalizeIssueKey(issueKey);


    if (!normalizedKey) {

      return {

        authorized: false,

        code: 'INVALID_ISSUE_KEY',

        message:
          'A valid Jira issue key is required.'

      };

    }


    try {

      const response =
        await jiraRequest({

          path: route`/rest/api/3/issue/${normalizedKey}?fields=summary`,

          requester: this.requestJira,

          options: {
            method: 'GET',

            headers: {
              Accept: 'application/json'
            }
          }

        });


      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status === 404
      ) {

        return {

          authorized: false,

          code: 'ISSUE_ACCESS_UNAVAILABLE',

          message:
            'The requested issue is unavailable or inaccessible.'

        };

      }


      if (!response.ok) {

        return {

          authorized: false,

          code: 'AUTHORIZATION_CHECK_FAILED',

          message:
            'Unable to verify access to the requested issue.'

        };

      }


      const issue = await response.json();


      // Reject incomplete Jira responses.

      if (
        !issue?.id ||
        !this.normalizeIssueKey(issue?.key)
      ) {

        return {

          authorized: false,

          code: 'AUTHORIZATION_CHECK_FAILED',

          message:
            'Jira returned incomplete issue information.'

        };

      }


      return {

        authorized: true,

        accountId,

        issueKey: issue.key,

        issueId: issue.id

      };


    } catch {

      return {

        authorized: false,

        code: 'AUTHORIZATION_CHECK_FAILED',

        message:
          'Unable to verify authenticated Jira access.'

      };

    }

  }

}