
import api, { route } from '@forge/api';
import { extractText } from '../../../shared/utils/adf.js';
import { mapWithConcurrency } from '../utils/concurrency.js';

export class ConfluenceContextAdapter {
  async collect(jiraContext) {
    const issueKey = jiraContext.issue.key;

    const terms = [
      issueKey,
      ...(jiraContext.labels || [])
    ]
      .filter(term =>
        typeof term === 'string' &&
        /^[a-zA-Z0-9_-]+$/.test(term)
      )
      .slice(0, 5);

    const uniqueTerms = [...new Set(terms)];

    if (!uniqueTerms.length) {
      return {
        status: 'unavailable',
        documents: [],
        reason: 'No usable search terms.'
      };
    }

    const expression = uniqueTerms
      .map(term => `text ~ "${term}"`)
      .join(' OR ');

    const cql =
      `type = page AND (${expression})`;

    const response = await api
      .asUser()
      .requestConfluence(
        route`/wiki/rest/api/search?cql=${cql}&limit=10`,
        {
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `Confluence search failed: ${response.status}`
      );
    }

    const search = await response.json();

    const candidates = [
      ...new Map(
        (search.results || [])
          .filter(result => result.content?.id)
          .map(result => [
            result.content.id,
            result
          ])
      ).values()
    ];

    const documents = [];
    const warnings = [];

    // Fetch page bodies through a bounded worker pool.
    const results = await mapWithConcurrency(
      candidates,
      3,
      candidate =>
        this.fetchPage(candidate, issueKey, uniqueTerms).then(
          value => ({ status: 'fulfilled', value }),
          reason => ({ status: 'rejected', reason })
        )
    );

    results.forEach((result, position) => {
      if (result.status === 'fulfilled') {
        documents.push(result.value);
      } else {
        warnings.push({
          source: 'confluence',
          code: 'PAGE_COLLECTION_FAILED',
          pageId: candidates[position].content.id,
          message: result.reason.message
        });
      }
    });

    documents.sort(
      (a, b) => b.relevanceScore - a.relevanceScore
    );

    const truncated = Boolean(search._links?.next);

    return {
      source: 'confluence',

      status:
        warnings.length || truncated
          ? 'partial'
          : 'collected',

      retrievedAt: new Date().toISOString(),

      search: {
        cql,
        terms: uniqueTerms,
        truncated
      },

      documents,
      warnings
    };
  }

  async fetchPage(candidate, issueKey, terms) {
    const pageId = candidate.content.id;

    const response = await api
      .asUser()
      .requestConfluence(
        route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`,
        {
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `Confluence page ${pageId}: ${response.status}`
      );
    }

    const page = await response.json();

    const rawBody =
      page.body?.atlas_doc_format?.value;

    if (!rawBody) {
      throw new Error('Page body unavailable.');
    }

    const adf =
      typeof rawBody === 'string'
        ? JSON.parse(rawBody)
        : rawBody;

    const fullText = extractText(adf).trim();

    const searchableText =
      `${page.title} ${fullText}`.toLowerCase();

    const matchedTerms = terms.filter(term =>
      searchableText.includes(term.toLowerCase())
    );

    const explicitIssueMention =
      new RegExp(
        `\\b${issueKey}\\b`,
        'i'
      ).test(searchableText);

    const relevanceScore =
      matchedTerms.length * 10 +
      (explicitIssueMention ? 50 : 0);

    return {
      id: page.id,
      type: 'DOCUMENT',
      title: page.title,
      spaceId: page.spaceId,
      authorId: page.authorId ?? null,

      status: page.status,

      version: page.version?.number ?? null,

      updatedAt:
        page.version?.createdAt ??
        candidate.lastModified ??
        null,

      webUrl:
        page._links?.webui ||
        candidate.url ||
        null,

      content: fullText.slice(0, 20000),

      contentTruncated:
        fullText.length > 20000,

      matchedTerms,
      explicitIssueMention,
      relevanceScore,

      relationship: explicitIssueMention
        ? 'DOCUMENT_MENTIONS_ISSUE'
        : 'POTENTIALLY_RELATED_DOCUMENT',

      evidence: {
        source: 'confluence',
        pageId: page.id,
        discoveryMethod: 'cql_search'
      }
    };
  }
}
