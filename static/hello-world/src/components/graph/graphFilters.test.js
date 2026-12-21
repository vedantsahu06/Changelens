import {
  FILTERS,
  matchesFilter,
  countByFilter,
  emptyStateFor
} from './graphFilters';

test('code filter includes Bitbucket code entities and keeps the root', () => {
  const nodes = [
    { id: 'issue:CL-1', type: 'ISSUE', data: { role: 'root' }, sources: ['jira'] },
    { id: 'source-file:1', type: 'SOURCE_FILE', data: { role: 'additional' }, sources: ['bitbucket'] },
    { id: 'code-symbol:2', type: 'CODE_SYMBOL', data: { role: 'additional' }, sources: ['bitbucket'] },
    { id: 'issue:CL-2', type: 'ISSUE', data: { role: 'blocker' }, sources: ['jira'] }
  ];

  expect(FILTERS.some(filter => filter.id === 'code')).toBe(true);
  expect(matchesFilter('root', 'code', nodes[0])).toBe(true);
  expect(matchesFilter('additional', 'code', nodes[1])).toBe(true);
  expect(matchesFilter('additional', 'code', nodes[2])).toBe(true);
  expect(matchesFilter('blocker', 'code', nodes[3])).toBe(false);

  const counts = countByFilter(nodes);
  expect(counts.code).toBe(2);
  expect(counts.all).toBe(3);
  expect(emptyStateFor('code', 0, 'CL-1').title).toBe('No Bitbucket code entities');
});
