/**
 * Reassessment for M5 — Release Confidence.
 *
 * The workflow reassesses release confidence as findings are resolved
 * (M5 -> human approval -> S1 -> S2 -> M5 again). This service compares
 * the current assessment with the previous one for the same user and
 * issue and lists what changed: the verdict, the score, conditions that
 * were cleared, new conditions and conditions whose gate changed.
 *
 * Pure functions only. The request handler loads and stores the compact
 * assessment records through the assessment repository.
 */

import {
  LIMITS
} from '../config/release-confidence.config.js';


/**
 * Compact record of an assessment, small enough to store per user and
 * issue.
 */
export function compactAssessment(result) {

  const conditions = result?.data?.conditions || [];

  return {
    snapshotId: result?.snapshotId || null,
    assessedAt: result?.metadata?.generatedAt || new Date().toISOString(),
    verdict: result?.summary?.verdict || null,
    readinessScore: result?.summary?.readinessScore ?? null,
    conditions: conditions
      .slice(0, LIMITS.maxConditionsStored)
      .map(condition => ({
        id: condition.id,
        title: String(condition.title || '').slice(0, 160),
        gate: condition.gate
      }))
  };

}


const OPEN = new Set(['blocker', 'warning', 'unknown', 'advisory']);


/**
 * Differences between the previous and the current compact assessment.
 * Returns null when there is no previous assessment.
 */
export function compareAssessments(previous, current) {

  if (!previous || !Array.isArray(previous.conditions) || !current) return null;

  const before = new Map(previous.conditions.map(condition => [condition.id, condition]));

  const after = new Map(current.conditions.map(condition => [condition.id, condition]));

  const cleared = [];

  const added = [];

  const changed = [];

  for (const [id, old] of before) {

    const now = after.get(id);

    if (OPEN.has(old.gate) && (!now || now.gate === 'passed')) {
      cleared.push({ id, title: now?.title || old.title, from: old.gate });
    } else if (now && now.gate !== old.gate) {
      changed.push({ id, title: now.title, from: old.gate, to: now.gate });
    }

  }

  for (const [id, now] of after) {
    if (!before.has(id) && OPEN.has(now.gate)) {
      added.push({ id, title: now.title, gate: now.gate });
    }
  }

  const scoreChange =
    typeof previous.readinessScore === 'number' && typeof current.readinessScore === 'number'
      ? current.readinessScore - previous.readinessScore
      : null;

  return {
    previousAssessedAt: previous.assessedAt || null,
    previousSnapshotId: previous.snapshotId || null,
    previousVerdict: previous.verdict || null,
    previousScore: previous.readinessScore ?? null,
    verdictChanged: previous.verdict !== current.verdict,
    scoreChange,
    cleared,
    added,
    changed,
    unchanged: cleared.length === 0 && added.length === 0 && changed.length === 0 && !scoreChange && previous.verdict === current.verdict
  };

}


/**
 * Which stored assessment to compare against. Records are kept as
 * { current, previous }: reloading the same snapshot compares against the
 * assessment before it, so the list of changes does not vanish on reload.
 */
export function selectBaseline(record, snapshotId) {

  if (!record) return null;

  if (record.current && record.current.snapshotId !== snapshotId) return record.current;

  return record.previous || null;

}


/**
 * Next stored record after an assessment.
 */
export function nextRecord(record, compact) {

  if (record?.current && record.current.snapshotId === compact.snapshotId) {
    return { current: compact, previous: record.previous || null };
  }

  return { current: compact, previous: record?.current || null };

}
