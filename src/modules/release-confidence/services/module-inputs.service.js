/**
 * Input handling for M5 — Release Confidence.
 *
 * M5 never repeats context discovery or upstream analysis. It consumes
 * the results that the orchestrator hands over for the same snapshot:
 *
 *   M1 Blast Radius            (required)  what the change could affect
 *   M2 Incident Memory         (required)  what failed before
 *   M4 Remediation Intelligence (required) the risk register and the plan
 *   M3 Change Governance       (optional)  review and approval obligations
 *
 * M4 already merges the M1, M2 and M3 findings into one risk register
 * with coverage, so M5 builds on that register. That keeps the number of
 * risks M5 reports identical to the number M4 reports. M1 and M3 are also
 * read directly, only for checks that M4 leaves out because nothing is
 * left to do (resolved prerequisites, satisfied obligations) and for
 * governance items M3 could not verify.
 */

export const USABLE_STATUSES = new Set(['completed', 'partial']);


export function isUsable(result) {

  return Boolean(
    result &&
    typeof result === 'object' &&
    USABLE_STATUSES.has(result.status)
  );

}


export function describeInputs({ m1, m2, m3, m4 }) {

  const describe = (result, required) => {

    if (!result) {
      return { status: 'unavailable', required, used: false };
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
    M3: describe(m3, false),
    M4: describe(m4, true)
  };

}


/**
 * Root issue facts M5 needs for wording and the graph.
 */
export function readChange(snapshot) {

  const issue = snapshot?.context?.jira?.issue || {};

  const key = issue.key || snapshot?.issueKey || null;

  return {
    key,
    summary: issue.summary || null,
    nodeId: key ? `issue:${key}` : null
  };

}


/**
 * Target releases (fix versions) M1 found for the change, so the verdict
 * can name what it is about. Informational only.
 */
export function readTargetReleases(m1) {

  return (m1?.data?.footprint?.releases || [])
    .filter(release => release && (release.name || release.id))
    .map(release => ({
      id: release.id ?? null,
      name: release.name || String(release.id),
      released: release.released === true,
      releaseDate: release.releaseDate || null
    }));

}
