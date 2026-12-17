/**
 * Stateless M3 analyzer for the shared orchestrator.
 *
 * Evaluates the governance rules for a snapshot and returns the resulting
 * obligations as an M3 module result. It has no access to stored state, so
 * every obligation is reported as REQUIRED with the default policy unless
 * a policy is supplied; it is what callers get when no persisted
 * governance state exists (for example Rovo or a first view).
 *
 * The issue panel and M4 use the stateful result built by the governance
 * service instead (stored lifecycle, project policy), supplied to the
 * orchestrator as a precomputed M3 result.
 */

import {
  evaluatePolicies
} from './services/policy-engine.service.js';

import {
  generateObligations
} from './services/obligation.service.js';

import {
  buildGovernanceResult
} from './services/governance-result.service.js';

import {
  normalizePolicy
} from './services/policy.service.js';


export function analyzeGovernance({
  snapshot,
  snapshotId,
  dependencies = {},
  metadata = {},
  policy = null,
  now = null
}) {
  const effective = policy || normalizePolicy(null).policy;

  // The snapshot time keeps age-based rules reproducible for a snapshot.
  const at = now || snapshot?.generatedAt || new Date().toISOString();

  const evaluation = evaluatePolicies({
    snapshot,
    m1: dependencies.M1 || null,
    m2: dependencies.M2 || null,
    policy: effective,
    now: at
  });

  return buildGovernanceResult({
    snapshotId,
    obligations: generateObligations(evaluation.requirements, { now: at }),
    limitations: evaluation.limitations,
    rules: evaluation.rules,
    metadata: {
      ...metadata,
      stateful: false,
      policySource: policy ? 'supplied' : 'default',
      evaluatedAt: at
    }
  });
}
