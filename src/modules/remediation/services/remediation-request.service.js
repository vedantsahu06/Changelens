/**
 * Request handling for M4 — Remediation Intelligence.
 *
 * Used by the issue panel resolver and the Rovo action. Like M2, M4 does
 * not repeat context discovery: it loads the context snapshot that M0
 * persisted for the authenticated user and issue (the repository enforces
 * ownership, issue isolation, expiry and integrity).
 *
 * Steps:
 *
 *   1. Validate the issue and account from the Forge invocation context
 *      (never from the payload) and the optional snapshot ID.
 *   2. Load the user's snapshot.
 *   3. Run M2 through its own request handler, which adds the targeted
 *      Confluence postmortem search, so M4 plans from the same incident
 *      history the panel shows.
 *   4. Run M4 through the shared orchestrator. M1 runs from the snapshot,
 *      M3 is used when implemented, and the M2 result is supplied as
 *      precomputed so it is not analysed twice.
 *
 * Dependencies are injected so the handler can be tested without Forge.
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


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const USABLE = new Set(['completed', 'partial']);


function failure(code, message) {

  return {
    success: false,
    module: 'M4',
    status: 'failed',
    error: {
      code,
      message
    }
  };

}


/**
 * Plain-language reason for an upstream module that could not be used.
 */
function upstreamFailureMessage(moduleId, result) {

  const names = { M1: 'blast radius', M2: 'incident history' };

  const reason = (result?.limitations || [])
    .map(item => (typeof item === 'string' ? item : item?.message))
    .find(Boolean);

  return `Remediation needs the ${names[moduleId] || moduleId} analysis, which ${
    result ? 'did not complete' : 'is unavailable'
  }${reason ? `: ${reason}` : '.'}`;

}


export function createRemediationRequestHandler({
  snapshotRepository,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  incidentMemoryHandler = null,
  // Optional: async (request, snapshotId) => stored M3 result or null.
  // When it returns a result, M4 uses the team's governance state
  // (verified evidence, waivers, project policy) instead of the stateless
  // M3 evaluation.
  governanceProvider = null,
  // Optional S3 provider for retained verified outcomes in M2/M4.
  retainedOutcomesProvider = null,
  analyze = runAnalysis,
  // Optional S1 workflow loader: (issueKey) => { S1, access, warnings }.
  // When given, the approved plan's tracked Jira work counts in M4's
  // coverage, exactly as in the panel's release analysis.
  loadWorkflow = null,
  logger = console
}) {

  if (!snapshotRepository) {
    throw new Error('Snapshot repository is required.');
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


  return async function handleRemediationRequest(request) {

    const issueKey = request?.context?.extension?.issue?.key;

    const accountId = request?.context?.accountId;

    const requestedSnapshotId = request?.payload?.snapshotId;


    if (typeof issueKey !== 'string' || !ISSUE_KEY_PATTERN.test(issueKey)) {
      return failure('ISSUE_CONTEXT_UNAVAILABLE', 'Jira issue context unavailable.');
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      return failure('AUTHENTICATION_REQUIRED', 'Authenticated account context unavailable.');
    }

    if (
      requestedSnapshotId !== undefined &&
      requestedSnapshotId !== null &&
      !isValidSnapshotId(requestedSnapshotId)
    ) {
      return failure('INVALID_SNAPSHOT_ID', 'The requested context snapshot ID is invalid.');
    }


    // Load the user's own persisted snapshot.

    let stored;

    try {

      stored = requestedSnapshotId
        ? await snapshotRepository.get(accountId, issueKey, requestedSnapshotId)
        : await snapshotRepository.getLatest(accountId, issueKey);

    } catch (error) {

      logger.warn?.('[ChangeLens M4] Snapshot retrieval rejected.', error?.message);

      return failure(
        'SNAPSHOT_INVALID',
        'The context snapshot could not be verified. Refresh the engineering context.'
      );

    }

    if (!stored?.snapshot) {
      return failure(
        'SNAPSHOT_UNAVAILABLE',
        'No current context snapshot is available. Discover engineering context first.'
      );
    }


    try {

      // M2 with the postmortem search, for exactly this snapshot.

      const incidentMemory = await handleIncidentMemory({
        payload: { snapshotId: stored.snapshotId },
        context: request.context
      });

      if (!incidentMemory?.success || !USABLE.has(incidentMemory.result?.status)) {
        return failure(
          'INCIDENT_MEMORY_UNAVAILABLE',
          incidentMemory?.error?.message
            ? `Remediation needs the incident history analysis, which failed: ${incidentMemory.error.message}`
            : upstreamFailureMessage('M2', incidentMemory?.result)
        );
      }


      // The stored snapshot does not carry its own persistence record;
      // attach it (on a copy) so the orchestrator uses the stored ID.

      const guardedSnapshot = await guardSnapshotCodeAccess(stored.snapshot, {
        accountId,
        cloudId: request?.context?.cloudId || null,
        installationId: installationIdFromContext(request?.context)
      });
      const snapshot = {
        ...guardedSnapshot,
        persistence: {
          status: 'persisted',
          snapshotId: stored.snapshotId
        }
      };

      // Load the approved mitigation plan and its verification state (S1 + S2).
      const workflowState = loadWorkflow
        ? await loadWorkflow(issueKey).catch(() => null)
        : null;

      // Stored governance state (M3), when available.
      // If unavailable, the orchestrator can fall back to stateless M3 evaluation.
      let governance = null;

      if (governanceProvider) {
        try {
          governance = await governanceProvider(request, stored.snapshotId, incidentMemory.result);
        } catch (error) {
          logger.warn?.(
            '[ChangeLens M4] Governance state unavailable.',
            error?.message
          );
        }
      }

      const analysis = analyze(snapshot, {
        modules: ['M4'],
        precomputed: {
          M2: incidentMemory.result,
          ...(governance ? { M3: governance } : {})
        },
        ...(workflowState?.S1
          ? {
              workflow: {
                S1: workflowState.S1,
                ...(workflowState.S2
                  ? { S2: workflowState.S2 }
                  : {}),
                ...(workflowState.S3
                  ? { S3: workflowState.S3 }
                  : {})
              }
            }
          : {})
      });

      const result = analysis?.modules?.M4;

      if (!result) {
        return failure('ANALYSIS_FAILED', 'Remediation analysis failed.');
      }

      if (result.status === 'not_executed') {
        const missing = ['M1', 'M2'].find(id => !USABLE.has(analysis.modules?.[id]?.status));
        return failure(
          'DEPENDENCY_UNAVAILABLE',
          upstreamFailureMessage(missing || 'M1', analysis.modules?.[missing || 'M1'])
        );
      }

      if (result.status === 'failed') {
        logger.error?.(
          '[ChangeLens M4] Remediation analysis failed.',
          (result.limitations || []).map(item => item.code).join(',')
        );
        return failure('ANALYSIS_FAILED', 'Remediation analysis failed.');
      }

      return {
        success: true,
        module: 'M4',
        result,
        upstream: {
          M1: analysis.modules.M1?.status || 'unavailable',
          M2: incidentMemory.result.status,
          M3: analysis.modules.M3?.status || 'unavailable'
        }
      };

    } catch (error) {

      logger.error?.('[ChangeLens M4] Remediation analysis failed.', error?.message);

      return failure('ANALYSIS_FAILED', 'Remediation analysis failed.');

    }

  };

}
