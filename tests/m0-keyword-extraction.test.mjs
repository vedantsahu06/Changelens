import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KeywordExtractionService,
  tokenize
} from '../src/modules/context-discovery/services/keyword-extraction.service.js';

const extractor = new KeywordExtractionService();

function context(summary, description = '', labels = [], components = []) {
  return { issue: { summary, description }, labels, components };
}

test('tokenize trims trailing hyphens and drops short fragments', () => {
  assert.deepEqual(tokenize('Timeout- related ab-- x rate-limit'), ['timeout', 'related', 'rate-limit']);
});

test('common words and URL fragments are not selected as keywords', () => {
  const result = extractor.extract(context(
    'Gateway timeout can also break checkout',
    'You can see https://www.example.com/browse here. Steps to reproduce: retry.'
  ));

  const terms = result.keywords.map(k => k.term);

  for (const noise of ['can', 'also', 'you', 'see', 'https', 'www', 'com', 'browse', 'here', 'steps', 'reproduce']) {
    assert.ok(!terms.includes(noise), `${noise} should be ignored`);
  }

  for (const signal of ['gateway', 'timeout', 'checkout']) {
    assert.ok(terms.includes(signal), `${signal} should be kept`);
  }
});

test('a word repeated in a long description cannot outweigh the summary', () => {
  const result = extractor.extract(context(
    'Payment gateway timeout',
    'logging '.repeat(40)
  ));

  const weight = term => result.keywords.find(k => k.term === term)?.weight;

  // Capped at two occurrences x description weight 2.
  assert.equal(weight('logging'), 4);
  assert.equal(weight('gateway'), 5);
  assert.equal(result.keywords[0].term !== 'logging', true);
});
