const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from',
  'this', 'that', 'these', 'those',
  'into', 'when', 'where', 'which',
  'should', 'would', 'could', 'must',
  'have', 'been', 'being', 'will',
  'are', 'was', 'were', 'not',
  'add', 'update', 'modify', 'implement',
  'ensure', 'prevent', 'create',
  'change', 'mechanism', 'system',
  'issue', 'task', 'work', 'using',
  'backend', 'frontend', 'feature',
  'caused', 'following', 'after',
  'before', 'during','service',
'services',
'integration',
'automatic',
'automatically',
'failed',
'failure',
'handle',
'handles',
'handling',
'processing',
'process',
'operation',
'operations'
]);


function tokenize(value = '') {

  return String(value)
    .toLowerCase()
    .match(/[a-z][a-z0-9-]{2,39}/g) || [];
}


export class KeywordExtractionService {

  extract(jiraContext, services = []) {

    const terms = new Map();

    const addTerms = (value, weight, source) => {

      for (const term of tokenize(value)) {

        if (STOP_WORDS.has(term)) {
          continue;
        }

        const existing = terms.get(term) || {
          term,
          weight: 0,
          sources: []
        };

        existing.weight += weight;

        existing.sources = [
          ...new Set([
            ...existing.sources,
            source
          ])
        ];

        terms.set(term, existing);
      }
    };


    // Issue summary.

    addTerms(
      jiraContext.issue.summary,
      5,
      'issueSummary'
    );


    // Issue description.

    addTerms(
      jiraContext.issue.description,
      2,
      'issueDescription'
    );


    // Engineering labels.

    for (const label of jiraContext.labels || []) {

      addTerms(label, 6, 'label');

    }


    // Component names.

    for (
      const component of
      jiraContext.components || []
    ) {

      addTerms(
        component.name,
        4,
        'component'
      );

    }


    // Discovered service names.

    for (const service of services) {

      addTerms(
        service.name || '',
        3,
        'affectedService'
      );

    }


    const keywords = Array.from(
      terms.values()
    )
      .sort((a, b) =>
        b.weight - a.weight ||
        a.term.localeCompare(b.term)
      )
      .slice(0, 12);


    const labels = [
      ...new Set(
        (jiraContext.labels || [])
          .map(label =>
            String(label).toLowerCase()
          )
          .filter(label =>
            /^[a-z0-9_-]{2,50}$/.test(label) &&
            !STOP_WORDS.has(label)
          )
      )
    ].slice(0, 8);


    return {
      keywords,
      labels,

      statistics: {
        extractedTerms: terms.size,
        selectedKeywords: keywords.length,
        selectedLabels: labels.length
      }
    };
  }
}