/**
 * ChangeLens module orchestrator.
 *
 * The architecture (section 4) calls for "a central orchestrator [that]
 * coordinates module execution and exposes results to the frontend, Rovo
 * and MCP". This orchestrator executes analytical modules against one
 * validated M0 context snapshot, in dependency order, using the shared
 * module registry and module-result contract.
 *
 * Rules:
 *   - Execution order is derived from MODULE_REGISTRY dependencies
 *     (topological order). Cycles are rejected.
 *   - M0 is the snapshot itself; it is never re-run here.
 *   - A module whose dependency did not produce a usable result
 *     (failed / not implemented / not executed) is NOT_EXECUTED, and the
 *     reason is recorded. Dependencies are never silently bypassed.
 *   - A module without a registered runner is NOT_IMPLEMENTED. Results
 *     are never fabricated.
 *   - Every runner result is validated against the shared contract and
 *     must carry the same module and snapshot identity.
 *   - Workflow modules (S1–S3) need human-approved prerequisites and are
 *     not executed by this analytical orchestrator.
 */

import {
  MODULE_REGISTRY
} from '../shared/contracts/module-registry.js';

import {
  createModuleResult,
  validateModuleResult,
  MODULE_STATUS
} from '../shared/contracts/module-result.js';


const USABLE_STATUSES = new Set([
  MODULE_STATUS.COMPLETED,
  MODULE_STATUS.PARTIAL
]);


/**
 * Returns the modules to run (requested modules plus their transitive
 * analytical dependencies) in dependency order.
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

    for (const dependency of definition.dependencies || []) {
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


function placeholder(moduleId, snapshotId, status, reason) {

  return createModuleResult({
    module: moduleId,
    snapshotId,
    status,
    limitations: [reason],
    metadata: { orchestrated: true }
  });

}


/**
 * @param {object} params
 * @param {object} params.runners   Map of module ID -> runner function.
 *        A runner receives { snapshot, snapshotId, dependencies } and
 *        returns (or resolves to) a module result.
 * @param {object} [params.registry] Module registry (defaults to shared).
 */
export function createModuleOrchestrator({
  runners = {},
  registry = MODULE_REGISTRY,
  logger = console
} = {}) {

  return {

    /**
     * Runs the requested analytical modules for one snapshot.
     */
    async run({
      snapshot,
      snapshotId,
      modules = Object.keys(registry).filter(
        id => registry[id].type === 'analytical'
      )
    }) {

      if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
        throw new Error('A valid context snapshot ID is required.');
      }

      const startedAt = Date.now();

      const order = resolveExecutionOrder(modules, registry);

      const results = {};


      for (const moduleId of order) {

        const definition = registry[moduleId];


        // M0 is the snapshot that was handed in.

        if (moduleId === 'M0') {

          results.M0 = snapshot && typeof snapshot === 'object'
            ? createModuleResult({
                module: 'M0',
                snapshotId,
                status:
                  snapshot.validation?.status === 'invalid'
                    ? MODULE_STATUS.FAILED
                    : MODULE_STATUS.COMPLETED,
                summary: {
                  validationStatus: snapshot.validation?.status || 'unknown'
                },
                metadata: { orchestrated: true, source: 'context-snapshot' }
              })
            : placeholder('M0', snapshotId, MODULE_STATUS.FAILED, 'Context snapshot unavailable.');

          continue;

        }


        if (definition.type === 'workflow') {

          results[moduleId] = placeholder(
            moduleId,
            snapshotId,
            MODULE_STATUS.NOT_EXECUTED,
            `Workflow module requires prerequisites: ${(definition.prerequisites || []).join(', ')}.`
          );

          continue;

        }


        // Never bypass an unusable dependency.

        const blocked = (definition.dependencies || []).filter(
          dependency => !USABLE_STATUSES.has(results[dependency]?.status)
        );

        if (blocked.length > 0) {

          results[moduleId] = placeholder(
            moduleId,
            snapshotId,
            MODULE_STATUS.NOT_EXECUTED,
            `Dependencies without usable results: ${blocked.join(', ')}.`
          );

          continue;

        }


        const runner = runners[moduleId];

        if (typeof runner !== 'function') {

          results[moduleId] = placeholder(
            moduleId,
            snapshotId,
            MODULE_STATUS.NOT_IMPLEMENTED,
            `${definition.name} is not implemented yet.`
          );

          continue;

        }


        try {

          const dependencies = Object.fromEntries(
            (definition.dependencies || []).map(dependency => [
              dependency,
              results[dependency]
            ])
          );

          const result = await runner({ snapshot, snapshotId, dependencies });

          const validation = validateModuleResult(result);

          if (
            !validation.valid ||
            result.module !== moduleId ||
            result.snapshotId !== snapshotId
          ) {
            throw new Error(
              `Runner returned an invalid result for ${moduleId}.`
            );
          }

          results[moduleId] = result;

        } catch (error) {

          logger.error?.(
            `[ChangeLens] Module ${moduleId} failed.`,
            error?.message
          );

          results[moduleId] = placeholder(
            moduleId,
            snapshotId,
            MODULE_STATUS.FAILED,
            `${definition.name} failed to execute.`
          );

        }

      }


      return {
        snapshotId,
        executionOrder: order,
        results,
        statuses: Object.fromEntries(
          Object.entries(results).map(([id, result]) => [id, result.status])
        ),
        durationMs: Date.now() - startedAt
      };

    }

  };

}
