
import api, { route } from '@forge/api';
import { extractText } from '../../../shared/utils/adf.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { describeConfluenceFailure } from '../../../shared/utils/confluence-access.js';

const SAFE_TERM = /^[a-zA-Z0-9_-]+$/;

/**
 * Builds the CQL used to find pages for an issue.
 *
 * Every term is searched as an exact phrase (`text ~ "\"CL-1\""`). A bare
 * `text ~ "CL-1"` is tokenised by Confluence into `CL` and `1`, which matches
 * almost any page in a busy space. Labels are additionally matched against
 * Confluence page labels, which are always lower case.
 */
export function buildConfluenceCql(terms, labels = []) {
  const clauses = terms.map(term => `text ~ "\\"${term}\\""`);

  const pageLabels = [
    ...new Set(labels.map(label => label.toLowerCase()))
  ];

  if (pageLabels.length > 0) {
    clauses.push(
      `label in (${pageLabels.map(label => `"${label}"`).join(', ')})`
    );
  }

  return `type = page AND (${clauses.join(' OR ')})`;
}

/**
 * True when `term` appears in `text` as a whole word. Hyphens and
 * underscores count as part of a word, so the label `api` does not match
 * "rapid" and `CL-1` does not match "CL-12".
 */
export function containsWholeTerm(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return new RegExp(
    `(^|[^a-z0-9_-])${escaped}($|[^a-z0-9_-])`,
    'i'
  ).test(text);
}

/**
 * Extracts a Confluence page ID from a Jira remote link URL. Supports the
 * classic `viewpage.action?pageId=123` form and the modern `/pages/123/...`
 * form.
 */
export function confluencePageIdFromUrl(url) {
  if (typeof url !== 'string') return null;

  const match =
    url.match(/[?&]pageId=(\d+)/) ||
    url.match(/\/pages\/(\d+)(?:[/?#]|$)/);

  return match ? match[1] : null;
}

export class ConfluenceContextAdapter {
  async collect(jiraContext) {
    const issueKey = jiraContext.issue.key;

    const labels = (jiraContext.labels || [])
      .filter(label =>
        typeof label === 'string' && SAFE_TERM.test(label)
      );

    const terms = [issueKey, ...labels]
      .filter(term =>
        typeof term === 'string' && SAFE_TERM.test(term)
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

    const cql = buildConfluenceCql(
      uniqueTerms,
      uniqueTerms.filter(term => term !== issueKey)
    );

    // Pages Jira already knows about ("mentioned in" remote links) and the
    // CQL search are independent, so run them together.
    const [response, linked] = await Promise.all([
      api
        .asUser()
        .requestConfluence(
          route`/wiki/rest/api/search?cql=${cql}&limit=10`,
          {
            headers: {
              Accept: 'application/json'
            }
          }
        ),

      this.fetchLinkedPages(issueKey)
    ]);

    // A denied or failed search is a known limitation, not a crash:
    // report it in plain words so the panel and Rovo can explain it.
    // Linked pages are read through the same Confluence access, so they
    // are not attempted either.
    if (!response.ok) {
      const failure = describeConfluenceFailure(
        response.status,
        'related documentation pages'
      );

      return {
        source: 'confluence',
        status: 'unavailable',
        retrievedAt: new Date().toISOString(),
        reason: failure.message,
        access: {
          code: failure.code,
          httpStatus: failure.status
        },
        search: {
          cql,
          terms: uniqueTerms,
          truncated: false,
          linkedPages: linked.candidates.length
        },
        documents: [],
        warnings: [
          ...linked.warnings,
          {
            source: 'confluence',
            code: failure.code,
            message: failure.message
          }
        ]
      };
    }

    const search = await response.json();

    // Explicitly linked pages come first so they survive de-duplication
    // with their stronger evidence.
    const candidates = [];
    const seenPageIds = new Set();

    for (const result of [
      ...linked.candidates,
      ...(search.results || [])
    ]) {
      const pageId = result.content?.id;

      if (!pageId || seenPageIds.has(String(pageId))) continue;

      seenPageIds.add(String(pageId));
      candidates.push(result);
    }

    const documents = [];
    const warnings = [...linked.warnings];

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

    // More pages can match than are read. That is a deliberate bound (the
    // most relevant pages are read), not a collection failure, so it does
    // not make the source "partial"; it is reported as search coverage.
    const truncated = Boolean(search._links?.next);

    return {
      source: 'confluence',

      status: warnings.length ? 'partial' : 'collected',

      retrievedAt: new Date().toISOString(),

      search: {
        cql,
        terms: uniqueTerms,
        truncated,
        totalMatches: Number.isFinite(search.totalSize)
          ? search.totalSize
          : null,
        linkedPages: linked.candidates.length
      },

      documents,
      warnings
    };
  }

  /**
   * Reads the issue's Jira remote links and returns the Confluence pages
   * among them as search-result-shaped candidates. Failure here only adds a
   * warning: the CQL search still runs.
   */
  async fetchLinkedPages(issueKey) {
    try {
      const response = await api
        .asUser()
        .requestJira(
          route`/rest/api/3/issue/${issueKey}/remotelink`,
          {
            headers: {
              Accept: 'application/json'
            }
          }
        );

      if (!response.ok) {
        throw new Error(
          `Remote link retrieval failed: ${response.status}`
        );
      }

      const links = await response.json();

      const candidates = (Array.isArray(links) ? links : [])
        .filter(link =>
          link.application?.type === 'com.atlassian.confluence' ||
          /\/wiki\//.test(link.object?.url || '')
        )
        .map(link => ({
          content: {
            id: confluencePageIdFromUrl(link.object?.url)
          },
          url: link.object?.url ?? null,
          explicitlyLinked: true
        }))
        .filter(candidate => candidate.content.id);

      return { candidates, warnings: [] };

    } catch (error) {
      return {
        candidates: [],
        warnings: [{
          source: 'confluence',
          code: 'REMOTE_LINK_COLLECTION_FAILED',
          message: error.message
        }]
      };
    }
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
      containsWholeTerm(searchableText, term)
    );

    // Jira only creates a "mentioned in" remote link when the page mentions
    // the issue, so a linked page counts as an explicit mention even if the
    // key is inside a macro the text extraction cannot see.
    const explicitlyLinked = candidate.explicitlyLinked === true;

    const explicitIssueMention =
      explicitlyLinked ||
      containsWholeTerm(searchableText, issueKey);

    const relevanceScore =
      matchedTerms.length * 10 +
      (explicitIssueMention ? 50 : 0) +
      (explicitlyLinked ? 50 : 0);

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
      explicitlyLinked,
      relevanceScore,

      relationship: explicitIssueMention
        ? 'DOCUMENT_MENTIONS_ISSUE'
        : 'POTENTIALLY_RELATED_DOCUMENT',

      evidence: {
        source: 'confluence',
        pageId: page.id,
        discoveryMethod: explicitlyLinked
          ? 'jira_remote_link'
          : 'cql_search'
      }
    };
  }
}
