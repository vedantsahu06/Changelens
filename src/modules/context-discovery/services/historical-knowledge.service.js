import {
  KeywordExtractionService,
  tokenize
} from './keyword-extraction.service.js';


// Candidates are tokenised exactly like the source issue, so a keyword can
// only fail to match because the word is genuinely absent.
function normalizeWords(text = '') {

  return new Set(tokenize(text));
}


export class HistoricalKnowledgeService {

  constructor({ historicalSearchAdapter }) {

    this.historicalSearchAdapter =
      historicalSearchAdapter;

    this.keywordExtractor =
      new KeywordExtractionService();
  }


  async discover(snapshot) {

    const jira = snapshot.context.jira;

    const operational =
      snapshot.context.jiraServiceManagement;

    const traversal =
      snapshot.context.dependencyTraversal;


    const extraction =
      this.keywordExtractor.extract(
        jira,
        operational?.services || []
      );


    const existingKeys = new Set([

      jira.issue.key,

      // The parent and subtasks are already part of the context.
      jira.relationships?.parent?.key,

      ...(jira.relationships?.subtasks || [])
        .map(subtask => subtask.key),

      ...(traversal?.issues || [])
        .map(issue => issue.key),

      ...(operational?.incidents || [])
        .map(incident => incident.key)

    ]);


    // Limit the first retrieval iteration
    // to projects represented in the context.

    const projects = [
      ...new Set([

        jira.project?.key,

        ...(operational?.incidents || [])
          .map(incident => incident.projectKey)

      ])
    ].filter(project =>
      typeof project === 'string' &&
      /^[a-zA-Z0-9_-]{1,40}$/.test(project)
    );


    const conditions = [];


    // Keyword search.

    for (
      const keyword of extraction.keywords
    ) {

      if (
        /^[a-z][a-z0-9-]{2,39}$/
          .test(keyword.term)
      ) {

        conditions.push(
          `text ~ "${keyword.term}"`
        );

      }
    }


    // Engineering label search.

    if (extraction.labels.length > 0) {

      conditions.push(
        `labels in (${
          extraction.labels
            .map(label => `"${label}"`)
            .join(', ')
        })`
      );

    }


    if (
      projects.length === 0 ||
      conditions.length === 0
    ) {

      return {
        source: 'jira',

        status: 'not-collected',

        extraction,

        candidates: [],

        warnings: [
          'Insufficient historical search context'
        ],

        statistics: {
          retrieved: 0,
          duplicatesExcluded: 0,
          unrelatedExcluded: 0,
          candidates: 0
        }
      };
    }


    const projectClause =
      projects.map(project =>
        `"${project}"`
      ).join(', ');


    const jql = [
      `project in (${projectClause})`,

      'statusCategory = Done',

      `(${conditions.join(' OR ')})`

    ].join(' AND ') +
      ' ORDER BY updated DESC';


    const search =
      await this.historicalSearchAdapter.search(
        jql
      );


    const candidates = [];

    const seen = new Set();

    let duplicatesExcluded = 0;

    let unrelatedExcluded = 0;


    for (const issue of search.issues) {

      if (
        existingKeys.has(issue.key) ||
        seen.has(issue.key)
      ) {

        duplicatesExcluded++;
        continue;

      }

      seen.add(issue.key);


      const summaryWords =
        normalizeWords(issue.summary);

      const descriptionWords =
        normalizeWords(issue.description);

      const issueLabels = new Set(
        issue.labels.map(label =>
          String(label).toLowerCase()
        )
      );


      const matchedKeywords =
        extraction.keywords
          .filter(keyword =>

            summaryWords.has(keyword.term) ||

            descriptionWords.has(keyword.term)

          )
          .map(keyword => keyword.term);


      const matchedLabels =
        extraction.labels.filter(
          label => issueLabels.has(label)
        );


      // Candidate filtering, not final
      // historical relevance scoring.

      const distinctMatches = new Set([
        ...matchedKeywords,
        ...matchedLabels
      ]);


      if (distinctMatches.size < 2) {

        unrelatedExcluded++;
        continue;

      }


      candidates.push({

        ...issue,

        relationship:
          'POTENTIALLY_RELATED_HISTORICAL_ISSUE',

        retrievalEvidence: {

          matchedKeywords,

          matchedLabels,

          matchedTermCount:
            distinctMatches.size,

          searchMethod:
            'JQL_KEYWORD_AND_LABEL_RETRIEVAL',

          explicitlyLinked: false
        }
      });
    }


    const warnings = [];


    if (!search.complete) {

      warnings.push(
        'Historical search pagination incomplete'
      );

    }


    return {

      source: 'jira',

      status:
        warnings.length > 0
          ? 'partial'
          : 'collected',

      extraction,

      query: jql,

      searchScope: {
        projects,

        statusCategory: 'Done',

        maxPages: 2
      },

      candidates,

      warnings,

      statistics: {

        retrieved: search.retrieved,

        pages: search.pages,

        duplicatesExcluded,

        unrelatedExcluded,

        candidates: candidates.length
      },

      collectedAt:
        new Date().toISOString()
    };
  }
}