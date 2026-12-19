/**
 * Confluence access for S2 proof: reads pages as the current user, so a
 * page is only accepted (and only shown) when that user can open it.
 *
 *   GET /wiki/api/v2/pages?id=1,2,3   one call for every page proof
 */

import { route } from '@forge/api';
import { confluenceRequest } from '../../../shared/utils/forge-request.js';


export class ConfluenceUnavailableError extends Error {

  constructor(message) {

    super(message);

    this.name = 'ConfluenceUnavailableError';

    this.code = 'CONFLUENCE_UNAVAILABLE';

  }

}


/**
 * Page ID from a Confluence URL or a bare ID:
 *   https://x.atlassian.net/wiki/spaces/ENG/pages/123456/Runbook
 *   https://x.atlassian.net/wiki/pages/viewpage.action?pageId=123456
 *   123456
 */
export function parseConfluencePageId(value) {

  const input = String(value || '').trim();

  if (/^[1-9][0-9]{0,18}$/.test(input)) return input;

  let url;

  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;

  const fromQuery = url.searchParams.get('pageId');

  if (fromQuery && /^[1-9][0-9]{0,18}$/.test(fromQuery)) return fromQuery;

  const match = url.pathname.match(/\/pages\/(?:edit-v2\/)?([1-9][0-9]{0,18})(?:\/|$)/);

  return match ? match[1] : null;

}


export class ConfluenceProofClient {

  constructor({
    requestConfluence = null
  } = {}) {

    this.requestConfluence = requestConfluence;

  }


  /**
   * Pages the current user can open, by ID. Pages that do not exist or
   * that the user cannot see are simply absent from the map.
   */
  async getPages(ids) {

    const unique = [...new Set((ids || []).filter(Boolean).map(String))].slice(0, 100);

    if (unique.length === 0) return new Map();

    let response;

    try {
      response = await confluenceRequest({
        path: route`/wiki/api/v2/pages?id=${unique.join(',')}&limit=${unique.length}`,
        options: { headers: { Accept: 'application/json' } },
        requester: this.requestConfluence
      });
    } catch {
      throw new ConfluenceUnavailableError('Confluence could not be reached.');
    }

    if (!response.ok) {
      throw new ConfluenceUnavailableError(
        response.status === 401 || response.status === 403
          ? 'ChangeLens cannot read Confluence on this site.'
          : 'Confluence pages could not be read.'
      );
    }

    let body = null;

    try {
      body = await response.json();
    } catch {
      body = null;
    }

    const base = body?._links?.base || '';

    const pages = new Map();

    for (const page of body?.results || []) {

      if (!page?.id) continue;

      pages.set(String(page.id), {
        id: String(page.id),
        title: page.title || 'Untitled page',
        status: page.status || null,
        version: page.version?.number ?? null,
        updatedAt: page.version?.createdAt || null,
        url: page._links?.webui ? `${base}${page._links.webui}` : null
      });

    }

    return pages;

  }

}
