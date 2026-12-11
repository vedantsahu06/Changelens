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


/**
 * Common English and boilerplate words that carry no meaning on their own.
 * They are kept separate from the domain-specific list above so it is
 * clear which words were chosen for engineering reasons.
 */
const COMMON_WORDS = [
  'about', 'above', 'again', 'all', 'also', 'any', 'because', 'below',
  'between', 'both', 'but', 'can', 'cannot', 'currently', 'did', 'does',
  'done', 'each', 'etc', 'even', 'every', 'get', 'gets', 'got', 'had',
  'has', 'here', 'how', 'its', 'just', 'like', 'made', 'make', 'many',
  'may', 'might', 'more', 'most', 'much', 'need', 'needed', 'needs',
  'new', 'now', 'one', 'only', 'other', 'our', 'out', 'over', 'per',
  'please', 'same', 'see', 'some', 'still', 'such', 'than', 'then',
  'there', 'they', 'their', 'them', 'thing', 'things', 'two', 'use',
  'used', 'uses', 'very', 'via', 'what', 'while', 'who', 'why', 'within',
  'without', 'yet', 'you', 'your',

  // Ticket template boilerplate.
  'steps', 'reproduce', 'expected', 'actual', 'description', 'summary',
  'acceptance', 'criteria',

  // Fragments of URLs pasted into descriptions.
  'http', 'https', 'www', 'com', 'org', 'net', 'html', 'atlassian',
  'browse', 'wiki'
];

for (const word of COMMON_WORDS) {
  STOP_WORDS.add(word);
}

/**
 * Lower-cases `value` and splits it into candidate terms: a letter followed
 * by letters, digits or hyphens (3 to 40 characters). Hyphens left at the
 * end of a token ("timeout-" from "timeout- related") are trimmed.
 */
export function tokenize(value = '') {

  return (
    String(value)
      .toLowerCase()
      .match(/[a-z][a-z0-9-]{2,39}/g) || []
  )
    .map(term => term.replace(/-+$/, ''))
    .filter(term => term.length >= 3);
}

/**
 * How many times one term may count from a single field. Without a cap a
 * long description that repeats a word drowns out the summary, labels and
 * components, which describe the change far better.
 */
const MAX_OCCURRENCES_PER_FIELD = 2;


export class KeywordExtractionService {

  extract(jiraContext, services = []) {

    const terms = new Map();

    const addTerms = (value, weight, source) => {

      const occurrences = new Map();

      for (const term of tokenize(value)) {

        if (STOP_WORDS.has(term)) {
          continue;
        }

        const seen = occurrences.get(term) || 0;

        if (seen >= MAX_OCCURRENCES_PER_FIELD) {
          continue;
        }

        occurrences.set(term, seen + 1);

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