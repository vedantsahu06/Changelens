import test from 'node:test';
import assert from 'node:assert/strict';

import { extractText } from '../src/shared/utils/adf.js';

const p = (...content) => ({ type: 'paragraph', content });
const t = text => ({ type: 'text', text });

test('extractText keeps existing plain text behaviour', () => {
  assert.equal(extractText(null), '');
  assert.equal(extractText('plain'), 'plain');
  assert.equal(
    extractText({ type: 'doc', content: [p(t('one'), { type: 'hardBreak' }, t('two')), p(t('three'))] }),
    'one\ntwo\nthree\n'
  );
  assert.equal(extractText(p({ type: 'mention', attrs: { text: '@Dana' } })), '@Dana\n');
});

test('extractText renders attribute-only inline nodes', () => {
  const doc = {
    type: 'doc',
    content: [
      p(
        t('Status '),
        { type: 'status', attrs: { text: 'BLOCKED' } },
        t(' since '),
        { type: 'date', attrs: { timestamp: String(Date.UTC(2026, 10, 3)) } },
        t(' '),
        { type: 'emoji', attrs: { shortName: ':fire:', text: '🔥' } },
        t(' see '),
        { type: 'inlineCard', attrs: { url: 'https://x.atlassian.net/browse/CL-7' } }
      )
    ]
  };

  assert.equal(
    extractText(doc),
    'Status BLOCKED since 2026-11-03 🔥 see https://x.atlassian.net/browse/CL-7\n'
  );
});

test('extractText includes expand titles and block cards', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'expand', attrs: { title: 'Root cause' }, content: [p(t('Connection pool exhausted'))] },
      { type: 'blockCard', attrs: { url: 'https://x.atlassian.net/wiki/pages/1' } },
      { type: 'rule' },
      p(t('end'))
    ]
  };

  assert.equal(
    extractText(doc),
    'Root cause\nConnection pool exhausted\nhttps://x.atlassian.net/wiki/pages/1\n\nend\n'
  );
});

test('extractText tolerates malformed attribute nodes', () => {
  assert.equal(extractText({ type: 'date', attrs: { timestamp: 'soon' } }), '');
  assert.equal(extractText({ type: 'status' }), '');
  assert.equal(extractText({ type: 'inlineCard', attrs: {} }), '');
});
