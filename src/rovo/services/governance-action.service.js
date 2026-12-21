import {
  resolveAnalysisSnapshot,
  verifyCloudContext,
  rovoFailure,
  DEFAULT_SNAPSHOT_MAX_AGE_MS
} from './rovo-snapshot.service.js';
import {
  handlerContextForRovo
} from '../../modules/code-intelligence/utils/identity.js';

const fail = (code, message) => rovoFailure('M3', code, message);
const clip = value => typeof value === 'string' ? value.slice(0, 600) : null;
const list = values => (Array.isArray(values) ? values : []).slice(0, 20).map(clip);
const ISSUE_KEY_IN_REFERENCE = /(?:^|:)([A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14})$/;

const userFacingReferences = values => {
  if (!Array.isArray(values)) return [];
  return [...new Set(values
    .map(value => String(value ?? '').match(ISSUE_KEY_IN_REFERENCE)?.[1])
    .filter(Boolean))]
    .slice(0, 20);
};

export function serializeGovernanceForRovo(result) {
  const obligations = result.data?.obligations || [];
  const proof = result.evidence || [];
  return {
    assessment: result.status === 'completed' ? 'Complete' : 'Incomplete',
    mode: 'Read-only preview; no governance records or approvals were changed.',
    evaluatedAt: result.metadata?.evaluatedAt || null,
    savedEvaluationAt: result.metadata?.savedEvaluationAt || null,
    policySource: result.metadata?.policySource || null,
    summary: result.summary,
    obligations: obligations.slice(0, 30).map(item => ({
      title: clip(item.title),
      severity: clip(item.severity),
      status: clip(item.lifecycleStatus),
      why: clip(item.description),
      recommendation: clip(item.recommendation),
      completionCriteria: clip(item.completionCriteria),
      requiredEvidence: list(item.requiredEvidence),
      evidenceReferences: userFacingReferences(item.evidenceRefs),
      owner: clip(item.owner),
      mitigationTask: clip(item.mitigationTaskKey),
      waiver: item.waived ? { reason: clip(item.waived.reason), at: clip(item.waived.at) } : null,
      verifiedEvidence: proof.filter(e => e.obligationId === item.id).slice(0, 10).map(e => ({
        type: clip(e.type), reference: clip(e.reference), verifiedAt: clip(e.verifiedAt)
      }))
    })),
    omittedObligations: Math.max(0, obligations.length - 30),
    limitations: (result.limitations || []).slice(0, 30).map(item => clip(item.message)),
    interpretation: 'An open or waived obligation is not proof of safety. Zero identified obligations is not proof that all governance requirements are satisfied. A person must record and approve governance in the panel.'
  };
}

export function createGovernanceAction({
  authorizationService, snapshotRepository, contextDiscoveryService,
  requestHandler, maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS,
  maxResponseBytes = 96 * 1024, logger = console
}) {
  return async function analyzeGovernanceForRovo(payload, context) {
    try {
      const issueKey = authorizationService.normalizeIssueKey(payload?.issueKey) ||
        authorizationService.normalizeIssueKey(payload?.context?.jira?.issueKey);
      if (!issueKey) return fail('INVALID_ISSUE_KEY', 'Provide a valid Jira issue key.');
      const authorization = await authorizationService.authorizeIssue(issueKey, context);
      if (!authorization.authorized) return fail(authorization.code, authorization.message);
      const cloudFailure = verifyCloudContext('M3', payload, context);
      if (cloudFailure) return cloudFailure;

      const resolved = await resolveAnalysisSnapshot({
        module: 'M3', authorization, payload, context, snapshotRepository,
        contextDiscoveryService, maxAgeMs, requirePersistence: true, logger
      });
      if (resolved.failure) return resolved.failure;
      if (!resolved.snapshotId ||
          String(resolved.snapshot?.context?.jira?.issue?.id) !== String(authorization.issueId) ||
          !['valid', 'valid-with-limitations'].includes(resolved.snapshot?.validation?.status) ||
          resolved.snapshot?.validation?.graphIntegrity !== 'passed') {
        return fail('CONTEXT_VALIDATION_FAILED', 'The current issue context could not be verified.');
      }
      const response = await requestHandler({
        payload: { snapshotId: resolved.snapshotId },
        context: handlerContextForRovo({ authorization, payload, context })
      });
      const result = response?.result;
      if (!response?.success || result?.module !== 'M3' ||
          result.snapshotId !== resolved.snapshotId ||
          !['completed', 'partial'].includes(result.status)) {
        return fail('GOVERNANCE_UNAVAILABLE', 'Governance could not be assessed for this issue.');
      }
      const output = {
        success: true, module: 'M3', status: result.status,
        issueKey: authorization.issueKey,
        governance: serializeGovernanceForRovo(result),
        execution: { contextMode: resolved.contextMode, contextCollectedAt: resolved.snapshotCreatedAt }
      };
      return Buffer.byteLength(JSON.stringify(output), 'utf8') > maxResponseBytes
        ? fail('RESPONSE_SIZE_LIMIT', 'The governance assessment exceeds the assistant response limit.')
        : output;
    } catch (error) {
      logger.error?.('[ChangeLens:Rovo] Governance failed', error?.name || 'Error');
      return fail('GOVERNANCE_FAILED', 'Unable to analyze governance for this issue.');
    }
  };
}
