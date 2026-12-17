// Run with: CI=true npx react-scripts test --watchAll=false   (inside static/hello-world)

import {
  EMPTY_FILTERS,
  describeGovernance,
  filterObligations,
  filterOptions,
  obligationTone,
  ownerText,
  personName,
  statusLabel
} from './governanceSelectors';


const OBLIGATIONS = [
  { id: 'a', ruleKey: 'UNRESOLVED_DEPENDENCY', ruleName: 'Unresolved dependency', category: 'dependency', severity: 'high', status: 'REQUIRED', owner: { accountId: 'u1', displayName: 'Uma' } },
  { id: 'b', ruleKey: 'STALE_DOCUMENTATION', ruleName: 'Stale documentation', category: 'documentation', severity: 'unknown', status: 'IN_PROGRESS', owner: { accountId: null } },
  { id: 'c', ruleKey: 'CROSS_TEAM_REVIEW', ruleName: 'Cross-team review', category: 'cross-team-review', severity: 'medium', status: 'VERIFIED', owner: { accountId: 'me-1', displayName: 'Me' } },
  { id: 'd', ruleKey: 'MISSING_VALIDATION_EVIDENCE', ruleName: 'Missing validation evidence', category: 'validation-evidence', severity: 'low', status: 'WAIVED', owner: { accountId: 'u1', displayName: 'Uma' } }
];

const ids = list => list.map(item => item.id);


test('filters by severity, status, category, rule and owner', () => {
  expect(ids(filterObligations(OBLIGATIONS, EMPTY_FILTERS))).toEqual(['a', 'b', 'c', 'd']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, severity: 'high' }))).toEqual(['a']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, status: 'open' }))).toEqual(['a', 'b']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, status: 'WAIVED' }))).toEqual(['d']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, category: 'documentation' }))).toEqual(['b']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, rule: 'CROSS_TEAM_REVIEW' }))).toEqual(['c']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, owner: 'unassigned' }))).toEqual(['b']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, owner: 'me' }, 'me-1'))).toEqual(['c']);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, owner: 'me' }, null))).toEqual([]);
  expect(ids(filterObligations(OBLIGATIONS, { ...EMPTY_FILTERS, owner: 'u1' }))).toEqual(['a', 'd']);
});

test('filter options list only values that are present', () => {
  const options = filterOptions(OBLIGATIONS);

  expect(options.severities).toEqual(['high', 'medium', 'low', 'unknown']);
  expect(options.owners).toEqual([{ value: 'u1', label: 'Uma' }, { value: 'me-1', label: 'Me' }]);
  expect(options.rules).toHaveLength(4);
});

test('waived is never shown as verified', () => {
  expect(statusLabel('WAIVED')).toBe('Waived');
  expect(obligationTone({ status: 'WAIVED', severity: 'high' })).toBe('neutral');
  expect(obligationTone({ status: 'VERIFIED', severity: 'high' })).toBe('success');
  expect(obligationTone({ status: 'REQUIRED', severity: 'critical' })).toBe('danger');
  expect(obligationTone({ status: 'REQUIRED', severity: 'unknown' })).toBe('historical');
});

test('describes the overall governance state', () => {
  expect(describeGovernance(null)).toBe('Not loaded');
  expect(describeGovernance({ evaluated: false })).toBe('Not evaluated yet');
  expect(describeGovernance({ evaluated: true, summary: { total: 0 } })).toBe('No governance obligations');
  expect(describeGovernance({
    evaluated: true,
    summary: { total: 4, open: 2, openCritical: 0, openHigh: 1, verified: 1, waived: 1 }
  })).toBe('2 open · 1 high · 1 verified · 1 waived');
});

test('owner and person names never show raw account IDs', () => {
  expect(ownerText({ accountId: null, team: 'Payments' })).toBe('Unassigned (Payments)');
  expect(ownerText({ accountId: 'u1', displayName: 'Uma', assignmentStatus: 'derived' })).toBe('Uma (suggested from Jira)');
  expect(ownerText({ accountId: 'u1', displayName: 'Uma', assignmentStatus: 'assigned' })).toBe('Uma');

  expect(personName('system', [])).toBe('ChangeLens');
  expect(personName('me-1', [], 'me-1')).toBe('You');
  expect(personName('u1', [{ accountId: 'u1', displayName: 'Uma' }])).toBe('Uma');
  expect(personName('u9', [])).toBe('A team member');
});
