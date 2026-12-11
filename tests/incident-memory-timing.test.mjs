import test from 'node:test';

import assert from 'node:assert/strict';

import {
  analyzeIncidentMemory
} from '../src/modules/incident-memory/index.js';

import {
  classifyLinkRole,
  classifyRecord,
  LINK_ROLE,
  RECORD_CLASS,
  RECORD_TIMING
} from '../src/modules/incident-memory/services/record-extraction.service.js';

import {
  describeAge
} from '../src/modules/incident-memory/services/finding-builder.service.js';

import {
  serializeIncidentMemoryForRovo
} from '../src/rovo/services/incident-memory-serializer.service.js';

import {
  createSnapshot,
  TEST_SNAPSHOT_ID
} from './fixtures/incident-memory-snapshot.mjs';


const DAY_MS = 24 * 60 * 60 * 1000;

const iso = offsetDays => new Date(Date.now() + offsetDays * DAY_MS).toISOString();


/**
 * Builds a snapshot shaped like the PLAT-30 demo issue: a change with a
 * single linked bug. `relationship` is the link name as seen from the
 * change, and `bugCreatedOffset` is the bug's creation time in days
 * relative to now (the change was created 10 days ago).
 */
function platSnapshot({
  relationship = 'blocks',
  bugCreatedOffset = 0,
  bugStatus = 'To Do',
  bugStatusCategory = 'new',
  bugPriority = 'Critical'
} = {}) {

  const base = createSnapshot();

  return {
    ...base,
    issueKey: 'PLAT-30',
    context: {
      jira: {
        issue: {
          id: '30',
          key: 'PLAT-30',
          summary: 'Datadog service connector upgrade',
          description: 'Upgrade the Datadog connector used by platform services.',
          issueType: 'Story',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          createdAt: iso(-10)
        },
        project: { id: '2', key: 'PLAT', name: 'Platform' },
        labels: [],
        components: [],
        relationships: {
          parent: null,
          subtasks: [],
          linkedIssues: [
            {
              id: 'l-1',
              type: 'Blocks',
              relationship,
              direction: 'outward',
              target: { id: '33511', key: 'PLAT-33511', summary: 'Bug in prod' }
            }
          ]
        }
      },
      dependencyTraversal: {
        status: 'collected',
        issues: [
          { key: 'PLAT-30', depth: 0 },
          {
            key: 'PLAT-33511',
            id: '33511',
            depth: 1,
            summary: 'Bug in prod',
            description: '',
            issueType: 'Bug',
            status: bugStatus,
            statusCategory: bugStatusCategory,
            resolution: bugStatusCategory === 'done' ? 'Fixed' : null,
            priority: bugPriority,
            createdAt: iso(bugCreatedOffset),
            labels: [],
            components: [],
            linkedIssues: []
          }
        ],
        relationships: []
      },
      jiraServiceManagement: { status: 'collected', incidents: [] },
      historicalKnowledge: { status: 'collected', candidates: [] },
      confluence: { status: 'collected', documents: [] },
      developmentContext: { status: 'collected', pullRequests: [] }
    },
    graph: {
      rootId: 'issue:PLAT-30',
      nodes: [
        { id: 'issue:PLAT-30', type: 'ISSUE', label: 'PLAT-30', data: {} },
        { id: 'issue:PLAT-33511', type: 'ISSUE', label: 'PLAT-33511', data: {} }
      ],
      edges: [
        {
          id: 'e1',
          source: 'issue:PLAT-30',
          target: 'issue:PLAT-33511',
          type: 'ISSUE_LINK',
          data: {}
        }
      ]
    }
  };

}


function analyze(snapshot) {

  return analyzeIncidentMemory({ snapshot, snapshotId: TEST_SNAPSHOT_ID });

}


test('classifyLinkRole reads link direction from the change side', () => {

  assert.equal(classifyLinkRole('blocks'), LINK_ROLE.DOWNSTREAM);
  assert.equal(classifyLinkRole('Blocks'), LINK_ROLE.DOWNSTREAM);
  assert.equal(classifyLinkRole('is blocked by'), LINK_ROLE.UPSTREAM);
  assert.equal(classifyLinkRole('depends on'), LINK_ROLE.UPSTREAM);
  assert.equal(classifyLinkRole('causes'), LINK_ROLE.CAUSED_BY_CHANGE);
  assert.equal(classifyLinkRole('is caused by'), LINK_ROLE.RELATED);
  assert.equal(classifyLinkRole('relates to'), LINK_ROLE.RELATED);
  assert.equal(classifyLinkRole(''), null);
  assert.equal(classifyLinkRole(null), null);

});


test('classifyRecord: link direction wins, then timing', () => {

  assert.equal(
    classifyRecord({ timing: RECORD_TIMING.BEFORE_CHANGE, linkRole: LINK_ROLE.DOWNSTREAM }),
    RECORD_CLASS.DOWNSTREAM
  );

  assert.equal(
    classifyRecord({ timing: RECORD_TIMING.AFTER_CHANGE, linkRole: LINK_ROLE.RELATED }),
    RECORD_CLASS.OPEN_RELATED
  );

  assert.equal(
    classifyRecord({ timing: RECORD_TIMING.BEFORE_CHANGE, linkRole: LINK_ROLE.RELATED }),
    RECORD_CLASS.HISTORICAL
  );

  // Unknown timing keeps the earlier behaviour (treated as history).
  assert.equal(
    classifyRecord({ timing: RECORD_TIMING.UNKNOWN, linkRole: null }),
    RECORD_CLASS.HISTORICAL
  );

});


test('describeAge uses plain words', () => {

  assert.equal(describeAge(0), 'today');
  assert.equal(describeAge(1), 'yesterday');
  assert.equal(describeAge(12), '12 days ago');
  assert.equal(describeAge(null), null);

});


test('PLAT-30: a new bug the change blocks is downstream risk, not a prior failure', () => {

  const result = analyze(platSnapshot());

  const categories = result.findings.map(finding => finding.category);

  assert.ok(!categories.includes('prior-failure'));

  assert.ok(categories.includes('downstream-risk'));

  const finding = result.findings.find(item => item.category === 'downstream-risk');

  assert.match(finding.title, /^Downstream bug waiting on this change: PLAT-33511/);
  assert.match(finding.description, /PLAT-30 blocks PLAT-33511/);
  assert.match(finding.description, /created today/);
  assert.match(finding.description, /not a past failure/);
  assert.doesNotMatch(finding.title + finding.description, /prior failure|historical/i);

  // Unresolved downstream (medium) raised by Critical priority.
  assert.equal(finding.severity, 'high');

  // The explicit-link signal is kept.
  assert.equal(finding.relationship, 'EXPLICIT_LINK');

  const match = result.data.historicalMatches.find(item => item.key === 'PLAT-33511');

  assert.equal(match.recordClass, RECORD_CLASS.DOWNSTREAM);
  assert.equal(match.timing, RECORD_TIMING.AFTER_CHANGE);
  assert.equal(match.linkRelationship, 'blocks');
  assert.equal(match.explicitlyLinked, true);

  assert.deepEqual(result.data.priorFailures, []);
  assert.deepEqual(result.data.downstreamRisks, ['PLAT-33511']);

  assert.equal(result.summary.priorFailures, 0);
  assert.equal(result.summary.downstreamRisks, 1);
  assert.equal(result.summary.historicalRecords, 0);
  assert.notEqual(result.summary.historicalRisk, 'high');
  assert.equal(result.summary.relatedRisk, 'high');
  assert.equal(result.summary.overallRisk, 'high');
  assert.match(result.summary.headline, /No past failures were found/);
  assert.match(result.summary.headline, /1 downstream issue\(s\) depend on this change \(PLAT-33511\)/);

});


test('PLAT-30: downstream records do not feed the historical fix strategy or checks', () => {

  const result = analyze(platSnapshot());

  const strategy = result.data.resolutionStrategy;

  assert.equal(strategy.mode, 'generate');
  assert.match(strategy.rationale, /No past failures were found/);
  assert.doesNotMatch(strategy.note, /new solution is required/i);

  for (const check of result.data.preventionChecks) {
    assert.ok(!check.sourceRecordKeys.includes('PLAT-33511'));
  }

  assert.deepEqual(result.data.rootCausePatterns, []);

});


test('a bug linked with "relates to" and created after the change is an open related bug', () => {

  const result = analyze(platSnapshot({ relationship: 'relates to', bugCreatedOffset: -1 }));

  const finding = result.findings.find(item => item.category === 'open-related-bug');

  assert.ok(finding, 'expected an open-related-bug finding');
  assert.match(finding.title, /^Open related bug: PLAT-33511/);
  assert.match(finding.description, /created after the change \(yesterday\)/);
  assert.equal(finding.severity, 'high');

  assert.equal(result.summary.openRelatedIssues, 1);
  assert.equal(result.summary.priorFailures, 0);
  assert.deepEqual(result.data.openRelatedIssues, ['PLAT-33511']);

});


test('a bug created before the change is still a prior failure (explicit link kept)', () => {

  const result = analyze(platSnapshot({ relationship: 'relates to', bugCreatedOffset: -40 }));

  const finding = result.findings.find(item => item.category === 'prior-failure');

  assert.ok(finding, 'expected a prior-failure finding');
  assert.match(finding.description, /explicitly linked to this change/);
  assert.equal(result.summary.priorFailures, 1);
  assert.equal(result.summary.historicalRisk, 'high');

});


test('a bug the change blocks is downstream even when it is older than the change', () => {

  const result = analyze(platSnapshot({ bugCreatedOffset: -40 }));

  const categories = result.findings.map(finding => finding.category);

  assert.ok(categories.includes('downstream-risk'));
  assert.ok(!categories.includes('prior-failure'));

});


test('a bug the change causes is a high-severity regression', () => {

  const result = analyze(platSnapshot({ relationship: 'causes', bugPriority: 'Medium' }));

  const finding = result.findings.find(item => item.category === 'downstream-risk');

  assert.match(finding.title, /caused by this change/);
  assert.equal(finding.severity, 'high');

});


test('a resolved downstream bug is low severity', () => {

  const result = analyze(platSnapshot({
    bugStatus: 'Done',
    bugStatusCategory: 'done',
    bugPriority: 'Medium'
  }));

  const finding = result.findings.find(item => item.category === 'downstream-risk');

  assert.equal(finding.severity, 'low');

});


test('graph overlay labels downstream work instead of a historical match', () => {

  const result = analyze(platSnapshot());

  const annotation = result.graphOverlay.annotations.find(
    item => item.targetId === 'issue:PLAT-33511'
  );

  assert.equal(annotation.kind, 'downstream-risk');
  assert.match(annotation.label, /Downstream work/);

});


test('Rovo serializer exposes record class and guidance against calling new records history', () => {

  const serialized = serializeIncidentMemoryForRovo(analyze(platSnapshot()));

  const record = serialized.historicalRecords.find(item => item.key === 'PLAT-33511');

  assert.equal(record.recordClass, 'DOWNSTREAM');
  assert.equal(record.jiraLink, 'blocks');
  assert.equal(record.timing, 'after-change');

  assert.ok(
    serialized.interpretationGuidance.some(line => /DOWNSTREAM/.test(line))
  );

  assert.match(serialized.historicalFixStrategy.meaning, /No previous fix applies/);

});
