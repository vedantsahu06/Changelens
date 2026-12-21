/**
 * Request handling for M5 — Release Confidence.
 *
 * Used by the issue panel resolver and the Rovo action. M5 repeats
 * neither context discovery nor any upstream analysis:
 *
 *   1. Validate the issue and account from the Forge invocation context
 *      (never from the payload) and the optional snapshot ID.
 *   2. Load the user's persisted snapshot (ownership, issue isolation,
 *      expiry and integrity are enforced by the snapshot repository).
 *   3. Run M2 once through its request handler, which adds the targeted
 *      Confluence postmortem search.
 *   4. Run M5 through the shared orchestrator with that M2 result as
 *      precomputed. In the same run the orchestrator computes M1, M3
 *      (once implemented) and M4 exactly once and hands them to M5.
 *   5. Compare with the previous assessment for this user and issue and
 *      store the new one (best effort; storage problems never fail the
 *      analysis).
 *
 * When an S1 workflow loader is supplied, the approved mitigation plan
 * and the live status of its Jira work are loaded first and passed to the
 * same run: M4 counts the tracked work in its coverage, S1 builds the
 * plan tracker and M5 reports the plan's progress. The response then also
 * carries S1 (`mitigation`) and the user's plan permissions
 * (`mitigationAccess`).
 *
 * The response carries the M4 result of the same run as well, so the
 * panel shows the mitigation plan and the readiness verdict from one
 * request and both always describe the same risks.
 *
 * Dependencies are injected so the handler can be tested without Forge.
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
  compactAssessment,
  compareAssessments,
  selectBaseline,
  nextRecord
} from './reassessment.service.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;

const USABLE = new Set(['completed', 'partial']);

const NAMES = {
  M1: 'blast radius',
  M2: 'incident history',
  M4: 'remediation'
};


function failure(code, message, extra = {}) {

  return {
    success: false,
    module: 'M5',
    status: 'failed',
    error: { code, message },
    ...extra
  };

}


function upstreamFailureMessage(moduleId, result) {

  const reason = (result?.limitations || [])
    .map(item => (typeof item === 'string' ? item : item?.message))
    .find(Boolean);

  return `Release confidence needs the ${NAMES[moduleId] || moduleId} analysis, which ${
    result ? 'did not complete' : 'is unavailable'
  }${reason ? `: ${reason}` : '.'}`;

}


export function createReleaseConfidenceRequestHandler({
  snapshotRepository,
  assessmentRepository = null,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  incidentMemoryHandler = null,
  // Optional S3 provider for retained verified outcomes in M2/M4.
  retainedOutcomesProvider = null,
  analyze = runAnalysis,
  loadWorkflow = null,
  governanceProvider = null,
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


  async function withReassessment(result, accountId, issueKey) {

    if (!assessmentRepository) return result;

    try {

      const record = await assessmentRepository.get(accountId, issueKey);

      const compact = compactAssessment(result);

      const reassessment = compareAssessments(selectBaseline(record, result.snapshotId), compact);

      await assessmentRepository.save(accountId, issueKey, nextRecord(record, compact));

      return reassessment
        ? { ...result, data: { ...result.data, reassessment } }
        : result;

    } catch (error) {

      logger.warn?.('[ChangeLens M5] Previous assessment unavailable.', error?.message);

      return result;

    }

  }


  return async function handleReleaseConfidenceRequest(request) {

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


    let stored;

    try {

      stored = requestedSnapshotId
        ? await snapshotRepository.get(accountId, issueKey, requestedSnapshotId)
        : await snapshotRepository.getLatest(accountId, issueKey);

    } catch (error) {

      logger.warn?.('[ChangeLens M5] Snapshot retrieval rejected.', error?.message);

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

      const incidentMemory = await handleIncidentMemory({
        payload: { snapshotId: stored.snapshotId },
        context: request.context
      });

      if (!incidentMemory?.success || !USABLE.has(incidentMemory.result?.status)) {
        return failure(
          'INCIDENT_MEMORY_UNAVAILABLE',
          incidentMemory?.error?.message
            ? `Release confidence needs the incident history analysis, which failed: ${incidentMemory.error.message}`
            : upstreamFailureMessage('M2', incidentMemory?.result)
        );
      }


      // Attach the persistence record on a copy, so the orchestrator
      // uses the stored snapshot ID (the stored object is not changed).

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

      let workflowState = null;

      if (loadWorkflow) {
        try {
          workflowState = await loadWorkflow(issueKey);
        } catch (error) {
          logger.warn?.('[ChangeLens M5] Mitigation plan state unavailable.', error?.message);
        }
      }

      // Stored governance state is optional. A provider failure must not
      // abort the release assessment; the orchestrator falls back to the
      // stateless governance evaluation and reports any limitation.
      let governance = null;

      if (governanceProvider) {
        try {
          governance = await governanceProvider(request, stored.snapshotId, incidentMemory.result);
        } catch (error) {
          logger.warn?.(
            '[ChangeLens M5] Governance state unavailable.',
            error?.name || 'Error'
          );
        }
      }

      const analysis = analyze(snapshot, {
        // S3 shares the same orchestrator run: it needs S1/S2 and must not
        // trigger a second analysis.
        modules: ['M5', 'S3'],
        precomputed: { M2: incidentMemory.result, ...(governance ? { M3: governance } : {}) },
        ...(workflowState?.S1
          ? {
              workflow: {
                S1: workflowState.S1,
                ...(workflowState.S2 ? { S2: workflowState.S2 } : {}),
                ...(workflowState.S3 ? { S3: workflowState.S3 } : {})
              }
            }
          : {})
      });

      const modules = analysis?.modules || {};

      const remediation = USABLE.has(modules.M4?.status) ? modules.M4 : null;

      const governanceResult = USABLE.has(modules.M3?.status) ? modules.M3 : null;

      const mitigationExtras = loadWorkflow
        ? {
            governance: governanceResult,
            mitigation: modules.S1 || null,
            verification: modules.S2 || null,
            knowledge: modules.S3 || null,
            mitigationAccess: {
              ...(workflowState?.access || { canApprove: false, canCreate: false, canAssign: false, canLink: false, canVerify: false, checked: false }),
              canRetain: Boolean(workflowState?.access?.canRetain ?? workflowState?.access?.canApprove)
            }
          }
        : {};

      const upstream = {
        M1: modules.M1?.status || 'unavailable',
        M2: incidentMemory.result.status,
        M3: modules.M3?.status || 'unavailable',
        M4: modules.M4?.status || 'unavailable'
      };

      const result = modules.M5;

      if (!result) {
        return failure('ANALYSIS_FAILED', 'Release confidence analysis failed.', { governance: governanceResult, remediation, upstream, ...mitigationExtras });
      }

      if (result.status === 'not_executed') {
        const missing = ['M1', 'M2', 'M4'].find(id => !USABLE.has(modules[id]?.status)) || 'M4';
        return failure(
          'DEPENDENCY_UNAVAILABLE',
          upstreamFailureMessage(missing, modules[missing]),
          { governance: governanceResult, remediation, upstream, ...mitigationExtras }
        );
      }

      if (result.status === 'failed') {
        logger.error?.(
          '[ChangeLens M5] Release confidence analysis failed.',
          (result.limitations || []).map(item => item.code).join(',')
        );
        return failure('ANALYSIS_FAILED', 'Release confidence analysis failed.', { governance: governanceResult, remediation, upstream, ...mitigationExtras });
      }

      return {
        success: true,
        module: 'M5',
        result: await withReassessment(result, accountId, issueKey),
        governance: governanceResult,
        remediation,
        upstream,
        ...mitigationExtras
      };

    } catch (error) {

      logger.error?.('[ChangeLens M5] Release confidence analysis failed.', error?.message);

      return failure('ANALYSIS_FAILED', 'Release confidence analysis failed.');

    }

  };

}
