/**
 * Permission-aware loading of retained outcomes for S3.
 *
 * The knowledge store is shared by the team, but knowledge derived from a
 * Jira issue must only be shown to people who can open that issue. Every
 * source issue in the index is checked through Jira's bulk fetch as the
 * current user (api.asUser): issues the user cannot see are absent from
 * the result and their outcomes are not exposed.
 *
 * Loading never fails an analysis. Storage or Jira access problems are
 * reported as warnings, and the safe direction is always chosen: shared
 * outcomes are hidden when access cannot be verified.
 */

import { activeEntries } from './knowledge-model.service.js';

import { LIMITS } from '../config/knowledge-retention.config.js';


export function createRetainedOutcomesLoader({
  knowledgeRepository,
  jiraClient,
  logger = console
}) {

  if (!knowledgeRepository || !jiraClient) {
    throw new Error('Knowledge repository and Jira client are required');
  }


  return async function loadAccessibleRetainedOutcomes({ currentIssueKey = null } = {}) {

    const warnings = [];

    let storageAvailable = true;

    let accessCheckAvailable = true;

    let currentRecord = null;

    let records = [];


    if (currentIssueKey) {

      try {

        currentRecord = await knowledgeRepository.get(currentIssueKey);

      } catch (error) {

        storageAvailable = false;

        logger.warn?.('[ChangeLens S3] Retained knowledge record unavailable.', error?.message);

        warnings.push({
          code: 'KNOWLEDGE_STORAGE_UNAVAILABLE',
          message: 'Retained verified outcomes could not be loaded.'
        });

      }

    }


    if (storageAvailable) {

      try {

        records = await knowledgeRepository.listActiveRecords();

      } catch (error) {

        storageAvailable = false;

        logger.warn?.('[ChangeLens S3] Retained knowledge index unavailable.', error?.message);

        warnings.push({
          code: 'KNOWLEDGE_STORAGE_UNAVAILABLE',
          message: 'Retained verified outcomes could not be loaded.'
        });

      }

    }


    const otherRecords = records.filter(record =>
      record.issueKey !== currentIssueKey &&
      activeEntries(record).length > 0
    );


    // Check which source changes the current user can open in Jira.

    const sourceKeys = otherRecords.map(record => record.issueKey);

    let accessibleKeys = new Set();

    if (sourceKeys.length > 0) {

      try {

        const fetched = await jiraClient.fetchWork(sourceKeys);

        accessibleKeys = new Set(
          [...(fetched?.issues?.values?.() || [])]
            .map(issue => issue?.key)
            .filter(Boolean)
        );

      } catch (error) {

        accessCheckAvailable = false;

        logger.warn?.('[ChangeLens S3] Retained knowledge access check unavailable.', error?.message);

        warnings.push({
          code: 'KNOWLEDGE_ACCESS_CHECK_UNAVAILABLE',
          message: 'Access to retained outcomes from other changes could not be checked, so they are not shown.'
        });

      }

    }


    const outcomes = [];

    let hiddenCount = 0;

    for (const record of otherRecords) {

      for (const entry of activeEntries(record)) {

        if (accessibleKeys.has(entry.sourceIssueKey)) {
          outcomes.push(entry);
        } else {
          hiddenCount += 1;
        }

      }

    }

    outcomes.sort((left, right) =>
      String(right.retainedAt || '').localeCompare(String(left.retainedAt || ''))
    );


    return {
      currentRecord,
      outcomes: outcomes.slice(0, LIMITS.maxSharedOutcomes),
      hiddenCount,
      storageAvailable,
      accessCheckAvailable,
      warnings
    };

  };

}
