/**
 * Rovo action services for S1 — Mitigation Management.
 *
 *   get-mitigation-plan    (GET)    The approved plan and its progress,
 *                                   or the proposed plan when none is
 *                                   approved yet. Read only.
 *   track-mitigation-work  (CREATE) Creates Jira work for actions of the
 *                                   APPROVED plan that have none. Rovo asks
 *                                   the user to confirm every non-GET
 *                                   action before it runs, and the agent
 *                                   prompt requires the agent to list what
 *                                   will be created first.
 *
 * Security model (same as the other ChangeLens Rovo actions):
 *   - the issue key is validated and authorised for the invocation
 *     principal; identity is never taken from the payload;
 *   - Jira calls run as that user, so Jira enforces permissions;
 *   - Rovo can never approve a plan (approval happens in the panel, where
 *     the engineer sees and edits the plan), never drop actions and never
 *     create work for anything that is not approved;
 *   - creating work goes through the same idempotent handler as the
 *     panel's Create button (lock, recovery, no duplicates).
 */

import {
  createReleaseConfidenceRequestHandler
} from '../../modules/release-confidence/services/release-confidence-request.service.js';

import {
  serializeMitigationForRovo
} from './mitigation-serializer.service.js';

import {
  resolveAnalysisSnapshot,
  verifyCloudContext,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';


const failure = (code, message) => rovoFailure('S1', code, message);

const MAX_RESPONSE_BYTES = 64 * 1024;


async function authorize(authorizationService, payload, context) {

  const issueKey =
    authorizationService.normalizeIssueKey(payload?.issueKey) ||
    authorizationService.normalizeIssueKey(payload?.context?.jira?.issueKey);

  if (!issueKey) {
    return { failure: failure('INVALID_ISSUE_KEY', 'Provide a valid Jira issue key.') };
  }

  const authorization = await authorizationService.authorizeIssue(issueKey, context);

  if (!authorization.authorized) {
    return { failure: failure(authorization.code, authorization.message) };
  }

  return { authorization };

}


function bounded(result) {

  return Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_RESPONSE_BYTES
    ? failure('RESPONSE_SIZE_LIMIT', 'The mitigation plan exceeds the assistant response limit.')
    : result;

}


export function createGetMitigationPlanAction({
  authorizationService,
  snapshotRepository,
  contextDiscoveryService,
  postmortemSearchAdapter = null,
  retainedOutcomesProvider = null,
  governanceProvider = null,
  loadWorkflow,
  requestHandler = null,
  maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  logger = console
}) {

  const handleRequest = requestHandler || createReleaseConfidenceRequestHandler({
    snapshotRepository,
    postmortemSearchAdapter,
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow,
    logger
  });

  return async function getMitigationPlanForRovo(payload, context) {

    try {

      const { authorization, failure: refused } = await authorize(authorizationService, payload, context);

      if (refused) return refused;

      const resolved = await resolveAnalysisSnapshot({
        module: 'S1',
        authorization,
        payload,
        context,
        snapshotRepository,
        contextDiscoveryService,
        maxAgeMs,
        requirePersistence: true,
        logger
      });

      if (resolved.failure) return resolved.failure;

      const response = await handleRequest({
        payload: resolved.snapshotId ? { snapshotId: resolved.snapshotId } : {},
        context: {
          accountId: authorization.accountId,
          extension: { issue: { key: authorization.issueKey } }
        }
      });

      if (!response?.remediation) {
        return failure(
          response?.error?.code || 'MITIGATION_PLAN_FAILED',
          response?.error?.message || 'Unable to read the mitigation plan for this issue.'
        );
      }

      return bounded({
        success: true,
        module: 'S1',
        issueKey: authorization.issueKey,
        mitigationPlan: serializeMitigationForRovo({
          mitigation: response.mitigation,
          remediation: response.remediation,
          access: response.mitigationAccess
        })
      });

    } catch (error) {

      logger.error?.('[ChangeLens:Rovo] Mitigation plan failed', error?.name || 'Error');

      return failure('MITIGATION_PLAN_FAILED', 'Unable to read the mitigation plan for this issue.');

    }

  };

}


/**
 * Parses "1, 3" into action numbers; "all" or empty means every untracked
 * planned action.
 */
export function parseActionNumbers(value) {

  if (value === undefined || value === null) return { all: true, numbers: [] };

  const text = String(value).trim().toLowerCase();

  if (!text || text === 'all') return { all: true, numbers: [] };

  const parts = text.split(/[\s,;]+/).filter(Boolean);

  const numbers = parts.map(part => Number(part.replace(/^#/, '')));

  if (numbers.some(number => !Number.isInteger(number) || number < 1 || number > 100)) {
    return null;
  }

  return { all: false, numbers: [...new Set(numbers)] };

}


export function createTrackMitigationWorkAction({
  authorizationService,
  planRepository,
  mitigationHandler,
  logger = console
}) {

  return async function trackMitigationWorkForRovo(payload, context) {

    try {

      const { authorization, failure: refused } = await authorize(authorizationService, payload, context);

      if (refused) return refused;

      const cloudFailure = verifyCloudContext('S1', payload, context);

      if (cloudFailure) return cloudFailure;

      const selection = parseActionNumbers(payload?.actions);

      if (!selection) {
        return failure('INVALID_ACTIONS', 'List action numbers from the approved plan, such as "1, 3", or "all".');
      }

      const record = await planRepository.get(authorization.issueKey);

      if (!record) {
        return failure(
          'NO_APPROVED_PLAN',
          'No mitigation plan is approved for this issue. An engineer approves the plan in the ChangeLens panel first; Rovo cannot approve plans.'
        );
      }

      let actionIds = [];

      if (!selection.all) {

        const missing = selection.numbers.filter(number => !record.items[number - 1]);

        if (missing.length > 0) {
          return failure('INVALID_ACTIONS', `The approved plan has no action number ${missing.join(', ')}.`);
        }

        actionIds = selection.numbers.map(number => record.items[number - 1].actionId);

      }

      const response = await mitigationHandler({
        payload: { operation: 'create-work', actionIds, revision: record.revision },
        context: {
          accountId: authorization.accountId,
          extension: { issue: { key: authorization.issueKey } }
        }
      });

      if (!response?.success) {
        return failure(response?.error?.code || 'CREATE_WORK_FAILED', response?.error?.message || 'Jira work could not be created.');
      }

      const titleOf = id => record.items.find(item => item.actionId === id)?.title || id;

      return bounded({
        success: true,
        module: 'S1',
        issueKey: authorization.issueKey,
        created: (response.created || []).map(entry => ({ jiraIssue: entry.issueKey, action: titleOf(entry.actionId) })),
        alreadyCreatedEarlier: (response.reused || []).map(entry => ({ jiraIssue: entry.issueKey, action: titleOf(entry.actionId) })),
        failed: (response.failed || []).map(entry => ({ action: entry.title || titleOf(entry.actionId), reason: entry.message })),
        notes: response.notes || []
      });

    } catch (error) {

      logger.error?.('[ChangeLens:Rovo] Track mitigation work failed', error?.name || 'Error');

      return failure('CREATE_WORK_FAILED', 'Jira work could not be created.');

    }

  };

}
