/**
 * M1 — Blast Radius Analysis public interface.
 *
 * Other parts of the app (the orchestrator, Rovo, tests) must import from
 * here rather than from internal files, so the module internals can change
 * without affecting consumers.
 */

export {
  analyzeBlastRadius,
  BLAST_RADIUS_ANALYSIS_VERSION,
  BLAST_RADIUS_RULE_SET
} from './blast-radius.analyzer.js';
