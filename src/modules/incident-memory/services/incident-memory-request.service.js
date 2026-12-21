/**
 * Request handling for M2 — Incident Memory.
 *
 * M2 does not repeat context discovery. It loads the context snapshot
 * that M0 already persisted for the authenticated user and issue, and
 * analyses it. The snapshot repository enforces ownership isolation,
 * issue isolation, expiry and integrity verification, so a user can only
 * analyse snapshots that were created from their own authorised context.
 *
 * The identity used to load the snapshot always comes from the Forge
 * invocation context (accountId, issue key), never from the payload. The
 * payload may only select which of the user's own snapshots to analyse.
 *
 * This factory takes its dependencies as arguments so it can be unit
 * tested without the Forge runtime.
 */

import {
  analyzeIncidentMemory
} from './incident-memory.service.js';

import {
  IncidentMemoryInputError,
  isValidSnapshotId
} from './input-validation.service.js';

import {
  guardSnapshotCodeAccess
} from '../../../shared/utils/snapshot-code-access.js';
import {
  installationIdFromContext
} from '../../code-intelligence/utils/identity.js';


const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;


function failure(code, message) {

  return {
    success: false,
    module: 'M2',
    status: 'failed',
    error: {
      code,
      message
    }
  };

}


/**
 * Runs M2's targeted postmortem search for the relevant records of a
 * first-pass result. Failures never fail the analysis: they are returned
 * as a search status and reported as a limitation.
 */
async function searchPostmortems(adapter, snapshot, firstPass, logger) {

  const keys = (firstPass.data?.historicalMatches || [])
    .filter(match =>
      match.recordType === 'INCIDENT' ||
      match.explicitlyLinked ||
      match.relevanceTier === 'strong'
    )
    .map(match => match.key);

  const knownPageIds = (snapshot.context?.confluence?.documents || [])
    .map(document => document?.id)
    .filter(Boolean);

  // When M0 already found that Confluence cannot be accessed, a second
  // search would fail the same way. Skip it; the M0 limitation already
  // explains why documentation is missing.

  const access = snapshot.context?.confluence?.access;

  if (access?.code === 'CONFLUENCE_ACCESS_DENIED') {

    return {
      documents: [],
      status: {
        status: 'skipped',
        reason: 'confluence-access-denied',
        searchedKeys: [],
        documentsFound: 0
      }
    };

  }

  try {

    const search = await adapter.search(keys, knownPageIds);

    return {
      documents: search.documents || [],
      status: {
        status: search.status,
        searchedKeys: search.searchedKeys || [],
        documentsFound: (search.documents || []).length
      }
    };

  } catch (error) {

    logger.warn?.(
      '[ChangeLens M2] Postmortem search failed.',
      error?.message
    );

    return {
      documents: [],
      status: {
        status: 'failed',
        // Plain-language reason from ConfluenceAccessError; other errors
        // are summarised generically so raw messages never reach users.
        code: error?.code || 'POSTMORTEM_SEARCH_FAILED',
        message: error?.name === 'ConfluenceAccessError'
          ? error.message
          : 'The postmortem search did not complete, so postmortems that only mention related incidents may be missing.',
        searchedKeys: keys,
        documentsFound: 0
      }
    };

  }

}


export function createIncidentMemoryRequestHandler({
  snapshotRepository,
  postmortemSearchAdapter = null,
  knowledgeRepository = null,
  // Optional S3 retained outcomes provider:
  //   async ({ issueKey, accountId, request }) =>
  //     { outcomes, warnings, hiddenCount, storageAvailable }
  // The provider is responsible for permission filtering as the current
  // user (see knowledge-retention/services/retained-outcomes.service.js).
  retainedOutcomesProvider = null,
  analyze = analyzeIncidentMemory,
  logger = console
}) {

  if (!snapshotRepository) {
    throw new Error('Snapshot repository is required.');
  }


  return async function handleIncidentMemoryRequest(request) {

    const issueKey = request?.context?.extension?.issue?.key;

    const accountId = request?.context?.accountId;

    const requestedSnapshotId = request?.payload?.snapshotId;


    if (
      typeof issueKey !== 'string' ||
      !ISSUE_KEY_PATTERN.test(issueKey)
    ) {
      return failure(
        'ISSUE_CONTEXT_UNAVAILABLE',
        'Jira issue context unavailable.'
      );
    }

    if (typeof accountId !== 'string' || !accountId.trim()) {
      return failure(
        'AUTHENTICATION_REQUIRED',
        'Authenticated account context unavailable.'
      );
    }

    if (
      requestedSnapshotId !== undefined &&
      requestedSnapshotId !== null &&
      !isValidSnapshotId(requestedSnapshotId)
    ) {
      return failure(
        'INVALID_SNAPSHOT_ID',
        'The requested context snapshot ID is invalid.'
      );
    }


    // Load the user's own persisted snapshot.

    let stored;

    try {

      stored = requestedSnapshotId
        ? await snapshotRepository.get(
            accountId,
            issueKey,
            requestedSnapshotId
          )
        : await snapshotRepository.getLatest(
            accountId,
            issueKey
          );

    } catch (error) {

      // Scope mismatches and integrity failures are reported without
      // exposing storage internals.

      logger.warn?.(
        '[ChangeLens M2] Snapshot retrieval rejected.',
        error?.message
      );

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


    // Revalidate Bitbucket code access before analysing stored code
    // evidence. If disconnected/revoked, code context and code graph
    // entities are stripped from this in-memory copy.
    stored = {
      ...stored,
      snapshot: await guardSnapshotCodeAccess(stored.snapshot, {
        accountId,
        cloudId: request?.context?.cloudId || null,
        installationId: installationIdFromContext(request?.context)
      })
    };


    try {

      // S3 retained outcomes, filtered for this user's Jira access by the
      // provider. Loading problems never fail the M2 analysis; they are
      // reported as limitations instead.
      let retainedOutcomes = [];

      let retentionInfo = null;

      if (retainedOutcomesProvider) {

        try {

          const loaded = await retainedOutcomesProvider({
            issueKey,
            accountId,
            request
          });

          retainedOutcomes = loaded?.outcomes || [];

          retentionInfo = {
            checked: true,
            warnings: loaded?.warnings || [],
            hiddenCount: loaded?.hiddenCount || 0,
            storageAvailable: loaded?.storageAvailable !== false
          };

        } catch (error) {

          logger.warn?.(
            '[ChangeLens M2] Retained verified outcomes unavailable.',
            error?.message
          );

          retentionInfo = {
            checked: true,
            warnings: [{
              code: 'KNOWLEDGE_STORAGE_UNAVAILABLE',
              message: 'Retained verified outcomes could not be loaded.'
            }],
            hiddenCount: 0,
            storageAvailable: false
          };

        }

      }

      let result = analyze({
        snapshot: stored.snapshot,
        snapshotId: stored.snapshotId,
        retainedOutcomes,
        retentionInfo
      });


      // Second pass with postmortems found by M2's targeted search.

      if (postmortemSearchAdapter && result.status !== 'failed') {

        const search = await searchPostmortems(
          postmortemSearchAdapter,
          stored.snapshot,
          result,
          logger
        );

        result = analyze({
          snapshot: stored.snapshot,
          snapshotId: stored.snapshotId,
          supplementalDocuments: search.documents,
          supplementalSearch: search.status,
          retainedOutcomes,
          retentionInfo
        });

      }


      // Persist the Resolution Knowledge Graph (best effort).

      let knowledgePersistence = { status: 'not-configured' };

      if (knowledgeRepository && result.status !== 'failed') {

        try {

          knowledgePersistence = await knowledgeRepository.save(
            result,
            accountId,
            issueKey
          );

        } catch (error) {

          logger.warn?.(
            '[ChangeLens M2] Resolution knowledge was not persisted.',
            error?.message
          );

          knowledgePersistence = { status: 'failed' };

        }

      }

      return {
        success: true,
        module: 'M2',
        result,
        knowledgePersistence,
        retainedOutcomes: retentionInfo
          ? {
              checked: true,
              included: result.data?.verifiedOutcomes?.length || 0
            }
          : { checked: false }
      };

    } catch (error) {

      if (error instanceof IncidentMemoryInputError) {
        return failure(error.code, error.message);
      }

      logger.error?.(
        '[ChangeLens M2] Incident Memory analysis failed.',
        error?.message
      );

      return failure(
        'ANALYSIS_FAILED',
        'Incident Memory analysis failed.'
      );

    }

  };

}
