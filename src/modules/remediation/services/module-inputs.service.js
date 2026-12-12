/**
 * Input handling for M4 — Remediation Intelligence.
 *
 * M4 never repeats context discovery or upstream analysis. It consumes
 * the results that the orchestrator hands over:
 *
 *   M1 Blast Radius   (required)  what the change could affect
 *   M2 Incident Memory (required) what failed before and what fixed it
 *   M3 Change Governance (optional) review and approval obligations
 *
 * M3 is optional because it is developed in parallel. When it is missing
 * M4 still produces a plan, states the gap as a limitation and reports a
 * partial result, so a missing governance check is never mistaken for a
 * passed one.
 */

export const USABLE_STATUSES = new Set(['completed', 'partial']);


/**
 * True when a module result can be used as input.
 */
export function isUsable(result) {

  return Boolean(
    result &&
    typeof result === 'object' &&
    USABLE_STATUSES.has(result.status)
  );

}


/**
 * Describes the state of each upstream input for the result metadata and
 * the limitations list.
 */
export function describeInputs({ m1, m2, m3 }) {

  const describe = (result, required) => {

    if (!result) {
      return {
        status: 'unavailable',
        required,
        used: false
      };
    }

    return {
      status: result.status,
      required,
      used: isUsable(result),
      snapshotId: result.snapshotId || null,
      analysisVersion: result.metadata?.analysisVersion || null
    };

  };

  return {
    M1: describe(m1, true),
    M2: describe(m2, true),
    M3: describe(m3, false)
  };

}


/**
 * Root issue facts that M4 needs for wording and ownership.
 */
export function readChange(snapshot) {

  const jira = snapshot?.context?.jira || {};

  const issue = jira.issue || {};

  const assignee = jira.people?.assignee || null;

  return {
    key: issue.key || snapshot?.issueKey || null,
    summary: issue.summary || null,
    nodeId: issue.key ? `issue:${issue.key}` : null,
    assignee: assignee?.accountId
      ? {
          accountId: assignee.accountId,
          displayName: assignee.displayName || null
        }
      : null
  };

}
