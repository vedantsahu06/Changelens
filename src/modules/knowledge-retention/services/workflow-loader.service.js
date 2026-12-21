/**
 * Loads the S1 + S2 + S3 workflow state for one change.
 *
 * Wraps the S1 + S2 verification loader and adds:
 *   - the retained knowledge record of the current change (what has
 *     already been signed off);
 *   - active retained outcomes from other changes the current user can
 *     open in Jira (permission-filtered by retained-outcomes.service);
 *   - warnings when storage or Jira access cannot be checked.
 *
 * Loading never fails an analysis: unavailable knowledge is reported as a
 * warning and S3 falls back to "nothing retained" rather than guessing.
 */

import { activeEntries } from './knowledge-model.service.js';


export function createKnowledgeWorkflowLoader({
  loadVerification,
  loadRetained,
  now = () => Date.now(),
  logger = console
}) {

  if (!loadVerification || !loadRetained) {
    throw new Error('Verification loader and retained outcomes loader are required');
  }


  return async function loadKnowledgeWorkflow(issueKey) {

    const base = await loadVerification(issueKey);

    if (!base?.S1) {
      return { ...base, S3: null };
    }

    let loaded;

    try {

      loaded = await loadRetained({ currentIssueKey: issueKey });

    } catch (error) {

      logger.warn?.('[ChangeLens S3] Retained knowledge unavailable.', error?.message);

      loaded = {
        currentRecord: null,
        outcomes: [],
        hiddenCount: 0,
        storageAvailable: false,
        accessCheckAvailable: false,
        warnings: [{
          code: 'KNOWLEDGE_STORAGE_UNAVAILABLE',
          message: 'Retained verified outcomes could not be loaded.'
        }]
      };

    }

    const warnings = [...(loaded.warnings || [])];

    return {
      ...base,
      access: {
        ...(base.access || {}),
        canRetain: Boolean(base.access?.canApprove)
      },
      warnings: [...(base.warnings || []), ...warnings],
      S3: {
        record: loaded.currentRecord || null,
        outcomes: loaded.outcomes || [],
        hiddenCount: loaded.hiddenCount || 0,
        storageAvailable: loaded.storageAvailable !== false,
        accessCheckAvailable: loaded.accessCheckAvailable !== false,
        retainedCount: activeEntries(loaded.currentRecord).length,
        now: new Date(now()).toISOString(),
        warnings
      }
    };

  };

}
