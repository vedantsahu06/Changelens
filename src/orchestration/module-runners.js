/**
 * Runners for the modules that are currently implemented.
 *
 * Each runner adapts a module's own entry point to the orchestrator's
 * runner signature: ({ snapshot, snapshotId, dependencies }) => result.
 * Teammates register their modules here as they are completed.
 */

import {
  analyzeIncidentMemory
} from '../modules/incident-memory/index.js';


export function createModuleRunners() {

  return {

    // M2 — Incident Memory depends only on M0 (the snapshot).
    M2: ({ snapshot, snapshotId }) =>
      analyzeIncidentMemory({ snapshot, snapshotId })

  };

}
