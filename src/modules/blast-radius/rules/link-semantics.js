/**
 * Jira issue link semantics for M1 (Blast Radius).
 *
 * A Jira link is stored relative to the issue it was read from:
 *   { sourceKey, targetKey, type, relationship, direction }
 * where `relationship` is the human-readable phrase that reads
 * "<sourceKey> <relationship> <targetKey>" (for example
 * "CL-1 is blocked by CL-2").
 *
 * This module converts such a link into a direction-neutral dependency:
 *   { prerequisiteKey, dependentKey, kind }
 * meaning "dependentKey cannot complete until prerequisiteKey does".
 *
 * Only explicit blocking / dependency link types are interpreted.
 * Anything else ("relates to", "duplicates", "clones", custom types)
 * returns null: M1 never invents a dependency from a weaker relationship.
 */

export const DEPENDENCY_KIND = Object.freeze({
  BLOCKS: 'blocks',
  DEPENDS_ON: 'depends-on'
});

function normalizeText(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Classifies a single Jira link.
 *
 * @param {object} link
 * @param {string} link.sourceKey     Issue the link was read from.
 * @param {string} link.targetKey     Issue on the other end.
 * @param {string} [link.type]        Jira link type name, e.g. "Blocks".
 * @param {string} [link.relationship] Phrase read from sourceKey's side.
 * @param {string} [link.direction]   "outward" | "inward".
 * @returns {{prerequisiteKey: string, dependentKey: string, kind: string} | null}
 */
export function classifyDependencyLink(link) {
  const sourceKey = link?.sourceKey;
  const targetKey = link?.targetKey;

  if (!sourceKey || !targetKey || sourceKey === targetKey) {
    return null;
  }

  const phrase = normalizeText(link.relationship);
  const typeName = normalizeText(link.type);

  const dependency = (prerequisiteKey, dependentKey, kind) => ({
    prerequisiteKey,
    dependentKey,
    kind
  });

  // "A is blocked by B"  ->  B must finish before A.
  if (/^(is )?blocked by$/.test(phrase)) {
    return dependency(targetKey, sourceKey, DEPENDENCY_KIND.BLOCKS);
  }

  // "A blocks B"  ->  A must finish before B.
  if (phrase === 'blocks') {
    return dependency(sourceKey, targetKey, DEPENDENCY_KIND.BLOCKS);
  }

  // "A depends on B"  ->  B must finish before A.
  if (phrase === 'depends on') {
    return dependency(targetKey, sourceKey, DEPENDENCY_KIND.DEPENDS_ON);
  }

  // "A is depended on by B"  ->  A must finish before B.
  if (phrase === 'is depended on by') {
    return dependency(sourceKey, targetKey, DEPENDENCY_KIND.DEPENDS_ON);
  }

  // Fallback for the standard "Blocks" link type when the phrase is
  // missing: Jira's outward description of "Blocks" is "blocks".
  if (!phrase && typeName === 'blocks') {
    if (link.direction === 'outward') {
      return dependency(sourceKey, targetKey, DEPENDENCY_KIND.BLOCKS);
    }

    if (link.direction === 'inward') {
      return dependency(targetKey, sourceKey, DEPENDENCY_KIND.BLOCKS);
    }
  }

  return null;
}
