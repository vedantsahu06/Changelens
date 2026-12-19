/**
 * Targeted postmortem search for M2 — Incident Memory.
 *
 * M0 searches Confluence using the change's issue key and labels, so a
 * post-incident review (PIR) that only mentions an incident key (for
 * example "OPS-1") is not collected. Once M2 knows which historical
 * records are relevant, this adapter searches Confluence for pages that
 * mention those record keys.
 *
 * - Requests run as the current user (asUser), so Confluence permissions
 *   are enforced and users never see pages they cannot open.
 * - The search is bounded: at most 8 keys, 10 search results and 5 page
 *   bodies per analysis.
 * - Only identifiers that match the Jira key format are placed in the
 *   query, so the CQL cannot be manipulated by record content.
 */

import { route } from '@forge/api';

import {
  extractText
} from '../../../shared/utils/adf.js';
import { confluenceRequest } from '../../../shared/utils/forge-request.js';

import {
  ConfluenceAccessError
} from '../../../shared/utils/confluence-access.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const MAX_KEYS = 8;

const MAX_PAGES = 5;

const MAX_CONTENT = 20000;


export class PostmortemSearchAdapter {

  constructor({ requester = null } = {}) {

    // The requester is injectable for testing; when absent the shared
    // Forge helper calls Confluence as the current user.
    this.requester = requester;

  }


  /**
   * @param {string[]} recordKeys     Keys of relevant historical records.
   * @param {string[]} knownPageIds   Page IDs already in the snapshot.
   */
  async search(recordKeys, knownPageIds = []) {

    const keys = [
      ...new Set(
        (recordKeys || []).filter(key =>
          typeof key === 'string' && ISSUE_KEY_PATTERN.test(key)
        )
      )
    ].slice(0, MAX_KEYS);


    if (keys.length === 0) {

      return {
        status: 'not-required',
        documents: [],
        warnings: []
      };

    }


    // Each key is searched as an exact phrase. A bare `text ~ "OPS-1"` is
    // tokenised by Confluence into "OPS" and "1", which matches almost any
    // page (the M0 Confluence adapter uses the same quoting).
    const cql =
      `type = page AND (${keys.map(key => `text ~ "\\"${key}\\""`).join(' OR ')})`;

    const response = await confluenceRequest({
      path: route`/wiki/rest/api/search?cql=${cql}&limit=10`,
      options: { headers: { Accept: 'application/json' } },
      requester: this.requester
    });

    if (!response.ok) {
      // Carries a plain-language message and a failure code (for example
      // CONFLUENCE_ACCESS_DENIED) that the request service reports.
      throw new ConfluenceAccessError(response.status, 'postmortems');
    }

    const search = await response.json();

    const known = new Set((knownPageIds || []).map(String));

    const pageIds = [
      ...new Set(
        (search.results || [])
          .map(result => result?.content?.id)
          .filter(Boolean)
          .map(String)
      )
    ]
      .filter(id => !known.has(id))
      .slice(0, MAX_PAGES);


    const documents = [];

    const warnings = [];

    const results = await Promise.allSettled(
      pageIds.map(id => this.fetchPage(id))
    );

    results.forEach((result, index) => {

      if (result.status === 'fulfilled') {
        documents.push(result.value);
      } else {
        warnings.push(`Page ${pageIds[index]} could not be read.`);
      }

    });


    return {
      status:
        warnings.length > 0 || Boolean(search._links?.next)
          ? 'partial'
          : 'collected',
      searchedKeys: keys,
      documents,
      warnings
    };

  }


  async fetchPage(pageId) {

    const response = await confluenceRequest({
      path: route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`,
      options: { headers: { Accept: 'application/json' } },
      requester: this.requester
    });

    if (!response.ok) {
      throw new Error(`Page ${pageId}: ${response.status}`);
    }

    const page = await response.json();

    const raw = page.body?.atlas_doc_format?.value;

    const adf = typeof raw === 'string' ? JSON.parse(raw) : raw;

    const content = adf ? extractText(adf).trim() : '';

    return {
      id: String(page.id),
      title: page.title || '',
      content: content.slice(0, MAX_CONTENT),
      contentTruncated: content.length > MAX_CONTENT,
      updatedAt: page.version?.createdAt ?? null,
      webUrl: page._links?.webui || null,
      explicitIssueMention: false,
      source: 'incident-memory-search'
    };

  }

}
