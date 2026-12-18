/**
 * Central analysis orchestrator.
 *
 * Runs the analytical modules registered in the shared module registry
 * against a single M0 context snapshot, in dependency order, and returns
 * one result per module following the shared module-result contract.
 * This is the single orchestrator for ChangeLens (M1 Blast Radius, M2
 * Incident Memory, M3 Change Governance, M4 Remediation Intelligence and
 * M5 Release Confidence are registered).
 *
 * Rules enforced here:
 *   - Execution order is derived from registry dependencies (topological
 *     order); circular dependencies are rejected.
 *   - Callers may request a subset of modules; their transitive
 *     dependencies run too, and nothing else does.
 *   - Modules receive the snapshot read-only; the orchestrator never
 *     modifies it.
 *   - A module only runs when every module it depends on produced a
 *     usable (completed or partial) result. Optional dependencies
 *     (registry optionalDependencies) run first and are passed on when
 *     usable, but never prevent the module from running.
 *   - Callers may supply results they already computed (precomputed),
 *     for example M2 with its Confluence postmortem search; they are
 *     validated like analyzer output and used instead of re-running.
 *   - Modules without an implementation are reported as
 *     "not_implemented", never with fabricated results.
 *   - A failing module is isolated: it is reported as "failed" and does
 *     not prevent independent modules from running.
 *   - Every result must follow the contract and carry the same module and
 *     snapshot identity it was asked for.
 *   - Workflow modules (S1-S3) need human-approved prerequisites. They
 *     run only when the caller supplies their workflow state (for S1 the
 *     approved mitigation plan, options.workflow.S1) and an implementation
 *     exists; otherwise they are reported as "not_executed" with those
 *     prerequisites. Workflow state is passed read-only to every analyzer
 *     (M4 uses the approved plan's tracked Jira work for its coverage).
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

import {
  analyzeIncidentMemory
} from '../modules/incident-memory/index.js';

import {
  analyzeGovernance
} from '../modules/governance/index.js';

import {
  analyzeRemediation
} from '../modules/remediation/index.js';

import {
  analyzeReleaseConfidence
} from '../modules/release-confidence/index.js';

import {
  analyzeMitigationManagement
} from '../modules/mitigation-management/index.js';

import {
  analyzeVerification
} from '../modules/verification/index.js';

import {
  analyzeKnowledgeRetention
} from '../modules/knowledge-retention/index.js';


export const ANALYSIS_SCHEMA_VERSION = '1.0.0';


// Implemented analyzers, keyed by module ID. Each analyzer receives
// { snapshot, snapshotId, dependencies, metadata } and returns a module
// result created with createModuleResult.
export const DEFAULT_ANALYZERS = Object.freeze({
  M1: analyzeBlastRadius,
  // M2 here analyses the snapshot alone. The panel's dedicated
  // analyzeIncidentMemory resolver additionally searches Confluence for
  // postmortems and records outcomes, so the context resolver does not
  // request M2 (see context.resolver.js).
  M2: ({ snapshot, snapshotId }) =>
    analyzeIncidentMemory({ snapshot, snapshotId }),
  // M3 here is stateless: it evaluates the governance rules with the
  // default policy and reports every obligation as REQUIRED. Callers with
  // stored governance state (the M3 and M4 resolvers) supply the stateful
  // result, with its evidence, waivers and project policy, as precomputed.
  M3: analyzeGovernance,
  // M4 uses M1 and M2 (required) and M3 (optional) from `dependencies`.
  M4: analyzeRemediation,
  // M5 uses M1, M2 and M4 (required) and M3, S1 and S2 (optional).
  M5: analyzeReleaseConfidence,
  // S1 tracks the approved mitigation plan (workflow module).
  S1: analyzeMitigationManagement,
  // S2 verifies the outcome of the plan's finished work (workflow module).
  S2: analyzeVerification,
  // S3 retains verified outcomes and post-release lessons (workflow module).
  S3: analyzeKnowledgeRetention
});


const USABLE_STATUSES = new Set([
  MODULE_STATUS.COMPLETED,
  MODULE_STATUS.PARTIAL
]);


/**
 * Returns the modules to run (the requested modules plus their transitive
 * dependencies) in dependency order. Throws on unknown modules and on
 * circular dependencies.
 */
export function resolveExecutionOrder(requested, registry = MODULE_REGISTRY) {
  const order = [];
  const state = new Map();

  function visit(moduleId, path) {
    const definition = registry[moduleId];

    if (!definition) {
      throw new Error(`Unknown ChangeLens module: ${moduleId}`);
    }

    if (state.get(moduleId) === 'done') return;

    if (state.get(moduleId) === 'visiting') {
      throw new Error(
        `Circular module dependency: ${[...path, moduleId].join(' -> ')}`
      );
    }

    state.set(moduleId, 'visiting');

    for (const dependency of [
      ...(definition.dependencies || []),
      ...(definition.optionalDependencies || [])
    ]) {
      visit(dependency, [...path, moduleId]);
    }

    state.set(moduleId, 'done');
    order.push(moduleId);
  }

  for (const moduleId of requested) {
    visit(moduleId, []);
  }

  return order;
}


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
 * @param {string[]} [options.modules] Modules to run (plus their
 *                                     dependencies). Defaults to every
 *                                     registered module.
 * @param {object} [options.registry]  Module registry (for tests).
 * @param {object} [options.precomputed] Results already computed for this
 *                                     snapshot, by module ID. Each must
 *                                     follow the contract, carry the same
 *                                     snapshot ID and be usable; otherwise
 *                                     the module runs normally.
 * @param {object} [options.workflow]  Human-approved workflow state by
 *                                     module ID (for example the approved
 *                                     plan for S1). Passed read-only to
 *                                     every analyzer.
 */
export function runAnalysis(
  snapshot,
  {
    analyzers = DEFAULT_ANALYZERS,
    modules: requested = null,
    registry = MODULE_REGISTRY,
    precomputed = {},
    workflow = null
  } = {}
) {
  const { snapshotId, persisted } = resolveSnapshotId(snapshot);

  const snapshotInvalid = snapshot?.validation?.status === 'invalid';

  const modules = {};

  const order = resolveExecutionOrder(
    requested || Object.keys(registry),
    registry
  );

  for (const moduleId of order) {
    const definition = registry[moduleId];

    // M0 is the snapshot itself.
    if (moduleId === 'M0') continue;

    if (
      definition.type === 'workflow' &&
      (typeof analyzers[moduleId] !== 'function' || !workflow?.[moduleId])
    ) {
      modules[moduleId] = notExecuted(
        moduleId,
        snapshotId,
        'PREREQUISITES_REQUIRED',
        `Workflow module requires prerequisites: ${(definition.prerequisites || []).join(', ')}.`
      );

      continue;
    }

    const supplied = precomputed?.[moduleId];

    if (
      supplied &&
      !snapshotInvalid &&
      validateModuleResult(supplied).valid &&
      supplied.module === moduleId &&
      supplied.snapshotId === snapshotId &&
      USABLE_STATUSES.has(supplied.status)
    ) {
      modules[moduleId] = supplied;

      continue;
    }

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

    const optional = (definition.optionalDependencies || []).filter(
      dependency => USABLE_STATUSES.has(modules[dependency]?.status)
    );

    const dependencies = Object.fromEntries(
      [...definition.dependencies, ...optional]
        .filter(dependency => dependency !== 'M0')
        .map(dependency => [dependency, modules[dependency]])
    );

    try {
      const result = analyzer({
        snapshot,
        snapshotId,
        dependencies,
        workflow,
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

      if (result.snapshotId !== snapshotId) {
        throw new Error(
          `Analyzer for ${moduleId} returned a result for another snapshot.`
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
