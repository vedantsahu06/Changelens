/**
 * Evidence tab formatting helpers (readable fields instead of raw JSON).
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  humanizeKey,
  isIsoDate,
  formatPrimitive,
  itemTitle,
  itemStatus,
  visibleEntries,
  isPrimitiveList,
  describeIssueLink
} from '../static/hello-world/src/utils/evidenceFormat.js';


test('humanizeKey turns field names into labels', () => {

  assert.equal(humanizeKey('linkedIssueKeys'), 'Linked issue keys');
  assert.equal(humanizeKey('slaBreached'), 'SLA breached');
  assert.equal(humanizeKey('createdAt'), 'Created');
  assert.equal(humanizeKey('collection_status'), 'Collection status');
  assert.equal(humanizeKey('prCount'), 'PR count');
  assert.equal(humanizeKey('explicit_link'), 'Explicit link');

});


test('formatPrimitive formats booleans, numbers, dates and enum values', () => {

  assert.equal(formatPrimitive(true), 'Yes');
  assert.equal(formatPrimitive(false), 'No');
  assert.equal(formatPrimitive(0), '0');
  assert.equal(formatPrimitive(0.12345), '0.12');
  assert.equal(formatPrimitive('EXPLICIT_LINK'), 'Explicit link');
  assert.equal(formatPrimitive('In Progress'), 'In Progress');
  assert.equal(formatPrimitive(''), null);
  assert.equal(formatPrimitive(null), null);
  assert.equal(formatPrimitive({ a: 1 }), null);

  assert.ok(isIsoDate('2026-12-11T10:00:00.000Z'));
  assert.ok(isIsoDate('2026-12-11'));
  assert.ok(!isIsoDate('PLAT-30'));

  const date = formatPrimitive('2026-12-11T10:00:00.000Z');
  assert.doesNotMatch(date, /T10:00:00/);
  assert.match(date, /2026/);

});


test('itemTitle and itemStatus pick a readable title and status', () => {

  assert.equal(itemTitle({ key: 'PLAT-1', summary: 'Upgrade' }), 'PLAT-1 — Upgrade');
  assert.equal(itemTitle({ title: 'Runbook' }), 'Runbook');
  assert.equal(itemTitle({ displayName: 'Ada' }), 'Ada');
  assert.equal(
    itemTitle({ relationship: 'blocks', target: { id: '1' }, targetKey: 'PLAT-2' }),
    'blocks PLAT-2'
  );
  assert.equal(itemTitle({ foo: 1 }), 'Foo: 1');
  assert.equal(itemTitle({ value: 'Sev 1' }), 'Sev 1');
  assert.equal(itemTitle({ nested: { a: 1 } }), null);

  assert.equal(itemStatus({ status: 'To Do' }), 'To Do');
  assert.equal(itemStatus({ target: { status: 'Done' } }), 'Done');
  assert.equal(itemStatus({}), null);

});


test('visibleEntries hides internal and empty fields and puts primitives first', () => {

  const entries = visibleEntries({
    id: '1',
    nodeId: 'issue:X',
    descriptionAdf: { type: 'doc' },
    nested: { a: 1 },
    empty: [],
    blank: '',
    status: 'Open',
    count: 2
  });

  assert.deepEqual(entries.map(([key]) => key), ['status', 'count', 'nested']);

  assert.deepEqual(
    visibleEntries({ key: 'A', summary: 'B', priority: 'High' }, ['key', 'summary']).map(([key]) => key),
    ['priority']
  );

});


test('isPrimitiveList', () => {

  assert.ok(isPrimitiveList(['a', 1, null]));
  assert.ok(!isPrimitiveList([{ a: 1 }]));

});


test('describeIssueLink explains the link from the change side', () => {

  assert.equal(
    describeIssueLink('blocks', 'PLAT-30', 'PLAT-33511'),
    'PLAT-30 blocks PLAT-33511. PLAT-33511 waits on this change.'
  );

  assert.match(
    describeIssueLink('is blocked by', 'PLAT-30', 'PLAT-1'),
    /cannot finish until PLAT-1 is done/
  );

  assert.equal(
    describeIssueLink('relates to', 'PLAT-30', 'PLAT-2'),
    'PLAT-30 relates to PLAT-2.'
  );

});


test('source names, status words and ARIs are made readable', () => {

  assert.equal(formatPrimitive('jiraServiceManagement'), 'Jira Service Management');
  assert.equal(formatPrimitive('collected'), 'Collected');
  assert.equal(formatPrimitive('indeterminate'), 'In progress');

  const keys = visibleEntries({
    serviceId: 'ari:cloud:graph::service/1',
    serviceIds: ['ari:cloud:graph::service/1'],
    resolutionDurationMillis: 3600000,
    resolutionDurationMinutes: 60
  }).map(([key]) => key);

  assert.deepEqual(keys, ['resolutionDurationMinutes']);

});
