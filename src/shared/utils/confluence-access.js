/**
 * Plain-language descriptions of Confluence request failures.
 *
 * ChangeLens is a Jira app with Confluence as an optional product. When
 * Confluence is not connected to the app on a site, or the current user
 * has no Confluence access, Confluence answers 401 or 403. Showing that
 * raw status ("Confluence search failed: 403") to users or to Rovo is not
 * helpful, so every Confluence caller maps the status through this helper
 * and reports a friendly limitation instead.
 */


export const CONFLUENCE_FAILURE = Object.freeze({
  ACCESS_DENIED: 'CONFLUENCE_ACCESS_DENIED',
  NOT_AVAILABLE: 'CONFLUENCE_NOT_AVAILABLE',
  RATE_LIMITED: 'CONFLUENCE_RATE_LIMITED',
  UNAVAILABLE: 'CONFLUENCE_UNAVAILABLE'
});


/**
 * Maps an HTTP status from a Confluence request to a failure description.
 *
 * @param {number} status  HTTP status of the failed response.
 * @param {string} [what]  What was being looked for, used in the message
 *                         (for example "documentation" or "postmortems").
 * @returns {{ code: string, status: number|null, message: string }}
 */
export function describeConfluenceFailure(status, what = 'Confluence pages') {

  const httpStatus = Number.isFinite(Number(status)) ? Number(status) : null;

  if (httpStatus === 401 || httpStatus === 403) {

    return {
      code: CONFLUENCE_FAILURE.ACCESS_DENIED,
      status: httpStatus,
      message:
        `Confluence could not be searched, so ${what} were not checked. ` +
        'ChangeLens may not be connected to Confluence on this site, or you may not have Confluence access.'
    };

  }

  if (httpStatus === 404) {

    return {
      code: CONFLUENCE_FAILURE.NOT_AVAILABLE,
      status: httpStatus,
      message:
        `Confluence is not available on this site, so ${what} were not checked.`
    };

  }

  if (httpStatus === 429) {

    return {
      code: CONFLUENCE_FAILURE.RATE_LIMITED,
      status: httpStatus,
      message:
        `Confluence is busy right now, so ${what} were not checked. Refresh in a minute to try again.`
    };

  }

  return {
    code: CONFLUENCE_FAILURE.UNAVAILABLE,
    status: httpStatus,
    message:
      `Confluence search is temporarily unavailable, so ${what} were not checked.`
  };

}


/**
 * Error thrown by Confluence callers that want the caller to decide how
 * to degrade. It carries the friendly message and the failure code.
 */
export class ConfluenceAccessError extends Error {

  constructor(status, what) {

    const failure = describeConfluenceFailure(status, what);

    super(failure.message);

    this.name = 'ConfluenceAccessError';

    this.code = failure.code;

    this.status = failure.status;

  }

}
