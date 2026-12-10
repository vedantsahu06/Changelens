const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;

const CLOUD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


function failure(code, message) {

  return {
    success: false,
    module: 'M0',
    status: 'failed',
    error: {
      code,
      message
    }
  };

}


export function createContextAction({

  authorizationService,

  contextDiscoveryService,

  evidenceSerializer,

  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,

  logger = console

}) {

  return async function discoverEngineeringContext(
    payload,
    context
  ) {

    const startedAt = Date.now();

    try {

      // Resolve the target issue.

      const issueKey =

        authorizationService.normalizeIssueKey(
          payload?.issueKey
        ) ||

        authorizationService.normalizeIssueKey(
          payload?.context?.jira?.issueKey
        );


      if (!issueKey) {

        return failure(
          'INVALID_ISSUE_KEY',
          'Provide a valid Jira issue key.'
        );

      }


      // Authorize using the invocation principal.

      const authorization =
        await authorizationService.authorizeIssue(
          issueKey,
          context
        );


      if (!authorization.authorized) {

        return failure(
          authorization.code,
          authorization.message
        );

      }


      // Resolve platform-provided cloud context.

      const cloudId =
        payload?.context?.cloudId;


      if (
        typeof cloudId !== 'string' ||
        !CLOUD_ID_PATTERN.test(cloudId)
      ) {

        return failure(
          'CLOUD_CONTEXT_UNAVAILABLE',
          'The Atlassian cloud context is unavailable.'
        );

      }


      // Verify installation cloud context
      // where available.

      const installationContexts =
        context?.installation?.contexts;


      const installationCloudIds =
        Array.isArray(installationContexts)

          ? installationContexts
              .map(item => item?.cloudId)
              .filter(Boolean)

          : [];


      if (
        installationCloudIds.length > 0 &&
        !installationCloudIds.includes(cloudId)
      ) {

        return failure(
          'CLOUD_CONTEXT_MISMATCH',
          'The cloud context does not match the installation.'
        );

      }


      logger.log?.(
        '[ChangeLens:Rovo] Discovery started'
      );


      // Execute existing M0.

      const snapshot =
        await contextDiscoveryService.discover(
          authorization.issueKey,
          cloudId
        );


      const discoveredIssue =
        snapshot?.context?.jira?.issue;


      // Reject incorrect issue identity.

      if (
        !discoveredIssue?.id ||

        String(discoveredIssue.id) !==
          String(authorization.issueId)
      ) {

        return failure(
          'CONTEXT_IDENTITY_MISMATCH',
          'The discovered context does not match the authorized issue.'
        );

      }


      // Reject invalid engineering snapshots.

      if (

        !['valid', 'valid-with-limitations']
          .includes(snapshot.validation?.status) ||

        snapshot.validation?.graphIntegrity !==
          'passed'

      ) {

        return failure(
          'CONTEXT_VALIDATION_FAILED',
          'Engineering context failed integrity validation.'
        );

      }


      // Generate bounded evidence.

      const evidence =
        evidenceSerializer.serialize(snapshot);


      const result = {

        success: true,

        module: 'M0',

        status: snapshot.validation.status,

        issueKey: authorization.issueKey,

        evidence,

        execution: {

          durationMs:
            Date.now() - startedAt,

          completedAt:
            new Date().toISOString(),

          contextMode: 'fresh-discovery',

          persisted: false

        }

      };


      // Enforce response size limit.

      const responseBytes =
        Buffer.byteLength(
          JSON.stringify(result),
          'utf8'
        );


      if (responseBytes > maxResponseBytes) {

        return failure(
          'RESPONSE_SIZE_LIMIT',
          'Engineering context exceeds the assistant response limit.'
        );

      }


      logger.log?.(
        '[ChangeLens:Rovo] Discovery completed',
        JSON.stringify({
          durationMs: result.execution.durationMs,
          responseBytes,
          validationStatus:
            snapshot.validation.status
        })
      );


      return result;


    } catch (error) {

      logger.error?.(
        '[ChangeLens:Rovo] Discovery failed',
        error?.name || 'Error'
      );


      return failure(
        'CONTEXT_DISCOVERY_FAILED',
        'Unable to collect authorized engineering context.'
      );

    }

  };

}