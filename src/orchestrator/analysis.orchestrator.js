/**
 * Central analysis orchestrator.
 *
 * Runs the analytical modules registered in the shared module registry
 * against a single M0 context snapshot, in dependency order, and returns
 * one result per module following the shared module-result contract.
 *
 * Rules enforced here:
 *   - Modules receive the snapshot read-only; the orchestrator never
 *     modifies it.
 *   - A module only runs when every module it depends on produced a
 *     usable (completed or partial) result.
 *   - Modules without an implementation are reported as
 *     "not_implemented", never with fabricated results.
 *   - A failing module is isolated: it is reported as "failed" and does
 *     not prevent independent modules from running.
 *   - An invalid snapshot is not analysed at all.
 *
 * The same output is intended for the frontend, Rovo and MCP.
 */

import { createHash } from 'node:crypto';

import {
  MODULE_REGISTRY
} from '../shared/contracts/module-registry.js';

import {
  createModuleResult,
  validateModuleResult,
  MODULE_STATUS
} from '../shared/contracts/module-result.js';

import {
  analyzeBlastRadius
} from '../modules/blast-radius/index.js';


export const ANALYSIS_SCHEMA_VERSION = '1.0.0';


// Implemented analyzers, keyed by module ID. Each analyzer receives
// { snapshot, snapshotId, dependencies, metadata } and returns a module
// result created with createModuleResult.
export const DEFAULT_ANALYZERS = Object.freeze({
  M1: analyzeBlastRadius
});


const USABLE_STATUSES = new Set([
  MODULE_STATUS.COMPLETED,
  MODULE_STATUS.PARTIAL
]);


/**
 * Returns the identifier that links module results to their snapshot.
 *
 * Uses the persisted snapshot ID when storage succeeded. Otherwise a
 * deterministic content hash prefixed with "unpersisted:" is used, so
 * results remain traceable to the exact snapshot content even though it
 * cannot be retrieved from storage later.
 */
export function resolveSnapshotId(snapshot) {
  const persistence = snapshot?.persistence;

  if (
    persistence?.status === 'persisted' &&
    typeof persistence.snapshotId === 'string' &&
    persistence.snapshotId.trim()
  ) {
    return {
      snapshotId: persistence.snapshotId,
      persisted: true
    };
  }

  const digest = createHash('sha256')
    .update(JSON.stringify({
      issueKey: snapshot?.issueKey ?? null,
      generatedAt: snapshot?.generatedAt ?? null,
      context: snapshot?.context ?? null
    }))
    .digest('hex');

  return {
    snapshotId: `unpersisted:${digest.slice(0, 32)}`,
    persisted: false
  };
}


/**
 * Runs all registered analytical and workflow modules.
 *
 * @param {object} snapshot M0 context snapshot.
 * @param {object} [options]
 * @param {object} [options.analyzers] Analyzer implementations by module
 *                                     ID (defaults to DEFAULT_ANALYZERS;
 *                                     overridable for tests).
 */
export function runAnalysis(
  snapshot,
  { analyzers = DEFAULT_ANALYZERS } = {}
) {
  const { snapshotId, persisted } = resolveSnapshotId(snapshot);

  const snapshotInvalid = snapshot?.validation?.status === 'invalid';

  const modules = {};

  // The registry lists modules in dependency order (M0..M5, S1..S3).
  for (const [moduleId, definition] of Object.entries(MODULE_REGISTRY)) {

    // M0 is the snapshot itself.
    if (moduleId === 'M0') continue;

    const analyzer = analyzers[moduleId];

    if (typeof analyzer !== 'function') {
      modules[moduleId] = createModuleResult({
        module: moduleId,
        snapshotId,
        status: MODULE_STATUS.NOT_IMPLEMENTED,
        metadata: { reason: 'Module not implemented.' }
      });

      continue;
    }

    if (snapshotInvalid) {
      modules[moduleId] = notExecuted(
        moduleId,
        snapshotId,
        'SNAPSHOT_INVALID',
        'The context snapshot failed integrity validation and was not analysed.'
      );

      continue;
    }

    const unmet = definition.dependencies.filter(dependency =>
      dependency !== 'M0' &&
      !USABLE_STATUSES.has(modules[dependency]?.status)
    );

    if (unmet.length > 0) {
      modules[moduleId] = notExecuted(
        moduleId,
        snapshotId,
        'DEPENDENCY_UNAVAILABLE',
        `Required module result(s) unavailable: ${unmet.join(', ')}.`
      );

      continue;
    }

    const dependencies = Object.fromEntries(
      definition.dependencies
        .filter(dependency => dependency !== 'M0')
        .map(dependency => [dependency, modules[dependency]])
    );

    try {
      const result = analyzer({
        snapshot,
        snapshotId,
        dependencies,
        metadata: { snapshotPersisted: persisted }
      });

      const validation = validateModuleResult(result);

      if (!validation.valid) {
        throw new Error(
          `Invalid ${moduleId} result: ${validation.errors.join('; ')}`
        );
      }

      if (result.module !== moduleId) {
        throw new Error(
          `Analyzer for ${moduleId} returned a result for ${result.module}.`
        );
      }

      modules[moduleId] = result;

    } catch (error) {
      modules[moduleId] = createModuleResult({
        module: moduleId,
        snapshotId,
        status: MODULE_STATUS.FAILED,
        limitations: [{
          id: `${moduleId.toLowerCase()}:limitation:execution-failed`,
          source: 'orchestrator',
          code: 'MODULE_EXECUTION_FAILED',
          message: error.message,
          affects: ['all']
        }]
      });
    }
  }

  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    snapshotId,
    snapshotPersisted: persisted,
    generatedAt: new Date().toISOString(),
    modules
  };
}


function notExecuted(moduleId, snapshotId, code, message) {
  return createModuleResult({
    module: moduleId,
    snapshotId,
    status: MODULE_STATUS.NOT_EXECUTED,
    limitations: [{
      id: `${moduleId.toLowerCase()}:limitation:${code.toLowerCase().replaceAll('_', '-')}`,
      source: 'orchestrator',
      code,
      message,
      affects: ['all']
    }]
  });
}
