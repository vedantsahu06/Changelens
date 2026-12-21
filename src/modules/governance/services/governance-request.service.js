/**
 * Request handling for M3 governance resolvers.
 *
 * Every request goes through the same checks before any governance data
 * is read or changed:
 *
 *   1. The issue comes from the Forge invocation context
 *      (context.extension.issue.key), never from the payload, so a caller
 *      cannot target another issue.
 *   2. The account comes from the authenticated Forge context, never from
 *      the payload.
 *   3. The issue is read from Jira as the user (proves access and gives
 *      the stable issue ID and project).
 *   4. The user's Jira permissions on the issue are read as the user and
 *      passed to the governance service, which enforces them per action.
 *
 * Evaluation reuses the existing upstream modules rather than recreating
 * them: the user's persisted M0 snapshot, M2 through its own request
 * handler (with the Confluence postmortem search, like the panel) and M1
 * through the shared orchestrator.
 *
 * Failures return { success: false, error: { code, message } } with safe
 * messages; internal errors are logged, never returned.
 *
 * This file is not re-exported from the module index because it imports
 * the orchestrator, which imports the module index.
 */

import {
  runAnalysis
} from '../../../orchestrator/analysis.orchestrator.js';

import {
  createIncidentMemoryRequestHandler,
  isValidSnapshotId
} from '../../incident-memory/index.js';

import {
  guardSnapshotCodeAccess
} from '../../../shared/utils/snapshot-code-access.js';
import {
  installationIdFromContext
} from '../../code-intelligence/utils/identity.js';

import {
  GovernanceError
} from './governance.service.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const USABLE = new Set(['completed', 'partial']);


function failure(code, message) {
  return {
    success: false,
    module: 'M3',
    error: { code, message }
  };
}


export function createGovernanceRequestHandler({
  governanceService,
  jira,
  snapshotRepository,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  retainedOutcomesProvider = null,
  incidentMemoryHandler = null,
  analyze = runAnalysis,
  logger = console
}) {

  if (!governanceService || !jira || !snapshotRepository) {
    throw new Error('Governance request handling requires the governance service, Jira adapter and snapshot repository.');
  }

  const handleIncidentMemory =
    incidentMemoryHandler ||
    createIncidentMemoryRequestHandler({
      snapshotRepository,
      postmortemSearchAdapter,
      knowledgeRepository,
      retainedOutcomesProvider,
      logger
    });


  /**
   * Authenticates the caller and resolves issue and permissions.
   */
  async function resolveContext(request) {
    const issueKey = request?.context?.extension?.issue?.key;
    const accountId = request?.context?.accountId;

    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      return { failure: failure('ISSUE_CONTEXT_UNAVAILABLE', 'Jira issue context unavailable.') };
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      return { failure: failure('AUTHENTICATION_REQUIRED', 'Authenticated account context unavailable.') };
    }

    let lookup;

    try {
      lookup = await jira.getIssue(issueKey);
    } catch (error) {
      logger.warn?.('[ChangeLens M3] Issue lookup failed.', error?.message);
      return { failure: failure('AUTHORIZATION_CHECK_FAILED', 'Unable to verify access to this issue.') };
    }

    if (!lookup?.ok) {
      return {
        failure: [401, 403, 404].includes(lookup?.status)
          ? failure('ISSUE_ACCESS_UNAVAILABLE', 'The issue is unavailable or you cannot access it.')
          : failure('AUTHORIZATION_CHECK_FAILED', 'Unable to verify access to this issue.')
      };
    }

    // The issue Jira returned must be the one in the invocation context.
    if (lookup.issue.key !== issueKey) {
      return { failure: failure('ISSUE_ACCESS_UNAVAILABLE', 'The issue is unavailable or you cannot access it.') };
    }

    let permissions;

    try {
      permissions = await jira.getPermissions(issueKey);
    } catch (error) {
      logger.warn?.('[ChangeLens M3] Permission check failed.', error?.message);
      permissions = null;
    }

    if (!permissions) {
      return { failure: failure('AUTHORIZATION_CHECK_FAILED', 'Unable to verify your permissions on this issue.') };
    }

    if (!permissions.BROWSE_PROJECTS) {
      return { failure: failure('ISSUE_ACCESS_UNAVAILABLE', 'The issue is unavailable or you cannot access it.') };
    }

    return {
      ctx: {
        accountId,
        issue: lookup.issue,
        permissions: {
          canBrowse: permissions.BROWSE_PROJECTS === true,
          canEdit: permissions.EDIT_ISSUES === true,
          canAdminister: permissions.ADMINISTER_PROJECTS === true,
          canCreateTasks: permissions.CREATE_ISSUES === true && permissions.LINK_ISSUES === true
        }
      }
    };
  }


  /**
   * Loads the user's snapshot and the upstream results M3 consumes.
   */
  async function loadUpstream(request, ctx, payload, precomputedM2 = null) {
    const requestedSnapshotId = payload?.snapshotId;

    if (
      requestedSnapshotId !== undefined &&
      requestedSnapshotId !== null &&
      !isValidSnapshotId(requestedSnapshotId)
    ) {
      throw new GovernanceError('INVALID_SNAPSHOT_ID', 'The requested context snapshot ID is invalid.');
    }

    let stored;

    try {
      stored = requestedSnapshotId
        ? await snapshotRepository.get(ctx.accountId, ctx.issue.key, requestedSnapshotId)
        : await snapshotRepository.getLatest(ctx.accountId, ctx.issue.key);
    } catch (error) {
      logger.warn?.('[ChangeLens M3] Snapshot retrieval rejected.', error?.message);
      throw new GovernanceError('SNAPSHOT_INVALID', 'The context snapshot could not be verified. Refresh the engineering context.');
    }

    if (!stored?.snapshot) {
      throw new GovernanceError('SNAPSHOT_UNAVAILABLE', 'No current context snapshot is available. Discover engineering context first.');
    }

    // M2 with the postmortem search, for exactly this snapshot. A failure
    // is not fatal: the historical rule reports a limitation instead.
    let m2 = precomputedM2?.snapshotId === stored.snapshotId && USABLE.has(precomputedM2.status)
      ? precomputedM2 : null;

    try {
      if (!m2) {
        const incidentMemory = await handleIncidentMemory({
          payload: { snapshotId: stored.snapshotId },
          context: request.context
        });

        if (incidentMemory?.success && USABLE.has(incidentMemory.result?.status)) {
          m2 = incidentMemory.result;
        }
      }
    } catch (error) {
      logger.warn?.('[ChangeLens M3] Incident memory unavailable.', error?.message);
    }

    const guardedSnapshot = await guardSnapshotCodeAccess(stored.snapshot, {
      accountId: ctx.accountId,
      cloudId: request?.context?.cloudId || null,
      installationId: installationIdFromContext(request?.context)
    });
    const snapshot = {
      ...guardedSnapshot,
      persistence: { status: 'persisted', snapshotId: stored.snapshotId }
    };

    const analysis = analyze(snapshot, {
      modules: ['M1'],
      ...(m2 ? { precomputed: { M2: m2 } } : {})
    });

    // An unusable M1 result is passed through: the policy engine checks
    // usability and reports the limitation.
    return {
      snapshot,
      snapshotId: stored.snapshotId,
      m1: analysis?.modules?.M1 || null,
      m2
    };
  }


  const OPERATIONS = {
    previewGovernance: async (ctx, payload, request) => ({
      result: await governanceService.previewModuleResult(ctx, await loadUpstream(request, ctx, payload))
    }),
    getGovernanceOverview: (ctx) => governanceService.getOverview(ctx),
    getGovernanceObligations: (ctx, payload) => governanceService.getObligations(ctx, payload?.filters || {}),
    getGovernanceObligation: (ctx, payload) => governanceService.getObligation(ctx, payload),
    evaluateGovernance: async (ctx, payload, request) =>
      governanceService.evaluate(ctx, await loadUpstream(request, ctx, payload)),
    // Refresh re-reads the latest snapshot and M1/M2, then re-evaluates.
    refreshGovernance: async (ctx, payload, request) =>
      governanceService.evaluate(ctx, await loadUpstream(request, ctx, payload)),
    assignGovernanceOwner: (ctx, payload) => governanceService.assignOwner(ctx, payload),
    updateGovernanceStatus: (ctx, payload) => governanceService.updateStatus(ctx, payload),
    submitGovernanceEvidence: (ctx, payload) => governanceService.submitEvidence(ctx, payload),
    verifyGovernanceEvidence: (ctx, payload) => governanceService.verifyEvidence(ctx, payload),
    acknowledgeGovernanceFinding: (ctx, payload) => governanceService.acknowledge(ctx, payload),
    waiveGovernanceObligation: (ctx, payload) => governanceService.waive(ctx, payload),
    createMitigationTask: (ctx, payload) => governanceService.createMitigationTask(ctx, payload),
    getGovernancePolicy: (ctx) => governanceService.getPolicy(ctx),
    updateGovernancePolicy: (ctx, payload) => governanceService.updatePolicy(ctx, payload)
  };


  /**
   * Returns the resolver function for an operation.
   */
  function handlerFor(operation) {
    const run = OPERATIONS[operation];

    if (!run) throw new Error(`Unknown governance operation: ${operation}`);

    return async function handleGovernanceRequest(request) {
      const payload = request?.payload ?? {};

      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        return failure('INVALID_REQUEST', 'The request is invalid.');
      }

      const resolved = await resolveContext(request);

      if (resolved.failure) return resolved.failure;

      try {
        const result = await run(resolved.ctx, payload, request);

        return { success: true, module: 'M3', ...result };
      } catch (error) {
        if (error instanceof GovernanceError) {
          return failure(error.code, error.message);
        }

        logger.error?.(`[ChangeLens M3] ${operation} failed.`, error?.name || 'Error', error?.message);

        return failure('GOVERNANCE_FAILED', 'The governance request could not be completed.');
      }
    };
  }


  /**
   * M3 result from stored state for downstream modules (M4). Returns null
   * when the caller cannot be resolved or no governance state exists.
   */
  async function moduleResultFor(request, snapshotId) {
    const resolved = await resolveContext(request);

    if (resolved.failure) return null;

    try {
      return await governanceService.moduleResult(resolved.ctx, snapshotId);
    } catch (error) {
      logger.warn?.('[ChangeLens M3] Governance result unavailable for M4.', error?.message);
      return null;
    }
  }


  async function previewModuleResultFor(request, snapshotId, m2 = null) {
    const resolved = await resolveContext(request);
    if (resolved.failure) return null;
    return governanceService.previewModuleResult(
      resolved.ctx, await loadUpstream(request, resolved.ctx, { snapshotId }, m2)
    );
  }

  return {
    operations: Object.keys(OPERATIONS),
    handlerFor,
    moduleResultFor,
    previewModuleResultFor
  };
}
