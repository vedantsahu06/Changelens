/**
 * Context map filters and their empty states.
 *
 * Every filter keeps the root node visible so the map stays anchored. When
 * a filter matches nothing else, the canvas would show a lone root node,
 * which reads like a bug. These helpers count matches per filter and give
 * a plain explanation for the empty case. Pure functions, unit-tested.
 */

export const FILTERS = [
  { id: 'all', label: 'All context' },
  { id: 'blocker', label: 'Blockers' },
  { id: 'related', label: 'Related work' },
  { id: 'ownership', label: 'Ownership' }
];


/**
 * True when a node is shown under the filter (root always is).
 */
export function matchesFilter(role, filter) {

  return (
    filter === 'all' ||
    role === 'root' ||
    role === filter ||
    (filter === 'related' && role === 'additional')
  );

}


/**
 * Number of non-root nodes each filter shows.
 */
export function countByFilter(nodes) {

  const counts = { all: 0, blocker: 0, related: 0, ownership: 0 };

  for (const node of nodes || []) {

    const role = node?.data?.role;

    if (role === 'root') continue;

    counts.all += 1;

    for (const filter of ['blocker', 'related', 'ownership']) {
      if (matchesFilter(role, filter)) counts[filter] += 1;
    }

  }

  return counts;

}


/**
 * Empty-state text for a filter with no matches, or null when there is
 * something to show.
 */
export function emptyStateFor(filter, count, changeLabel = 'this change') {

  if (count > 0) return null;

  switch (filter) {

    case 'blocker':
      return {
        title: 'No issues block this change',
        description: `Nothing in the collected context is linked as blocking ${changeLabel}.`
      };

    case 'related':
      return {
        title: 'No related work found',
        description: `No linked issues, pull requests, documents or services were found for ${changeLabel}.`
      };

    case 'ownership':
      return {
        title: 'No ownership information',
        description: `No owner, team or project was found for ${changeLabel} in the collected context.`
      };

    default:
      return {
        title: 'Nothing connected yet',
        description: `No entities connected to ${changeLabel} were found in the collected context.`
      };

  }

}
