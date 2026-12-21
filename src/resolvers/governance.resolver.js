import { kvs } from '@forge/kvs';
import { retainedOutcomesProvider } from '../modules/knowledge-retention/runtime';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  PostmortemSearchAdapter
} from '../modules/incident-memory/adapters/postmortem-search.adapter';

import {
  createGovernanceService,
  GovernanceRepository,
  buildGovernanceResult
} from '../modules/governance';

import {
  JiraGovernanceAdapter
} from '../modules/governance/adapters/jira-governance.adapter';

import {
  createGovernanceRequestHandler
} from '../modules/governance/services/governance-request.service';


// M3 — Change Governance.
//
// Governance state (obligations, evidence, acknowledgements, waivers and
// mitigation task references) is stored per issue in Forge KVS. Jira and
// Confluence are always called as the requesting user, so every read and
// mutation is subject to that user's own permissions. Evaluation reuses
// the persisted M0 snapshot, M1 and M2; it does not repeat discovery.

const jira = new JiraGovernanceAdapter();

const snapshotRepository = new SnapshotRepository({ storage: kvs });

const governanceService = createGovernanceService({
  repository: new GovernanceRepository({ storage: kvs }),
  jira
});

export const governanceRequests = createGovernanceRequestHandler({
  governanceService,
  jira,
  snapshotRepository,
  postmortemSearchAdapter: new PostmortemSearchAdapter(),
  retainedOutcomesProvider
});


export function registerGovernanceResolvers(resolver) {

  // Frontend usage, for example:
  //   invoke('getGovernanceOverview')
  //   invoke('evaluateGovernance', { snapshotId })
  //   invoke('submitGovernanceEvidence', { obligationId, type, reference, description })
  //   invoke('createMitigationTask', { obligationId, confirm: true })
  // The issue is always taken from the panel's Forge context.

  for (const operation of governanceRequests.operations) {
    resolver.define(operation, governanceRequests.handlerFor(operation));
  }

}

// The same read-only preview is used by Rovo, the panel and plan approval.
export async function governanceProvider(request, snapshotId, m2) {
  try {
    const result = await governanceRequests.previewModuleResultFor(request, snapshotId, m2);
    if (result) return result;
  } catch (error) {
    console.warn('[ChangeLens M3] Governance preview unavailable.', error?.name || 'Error');
  }
  // Do not silently substitute default policies for inaccessible saved state.
  return buildGovernanceResult({
    snapshotId, obligations: [],
    limitations: [{
      id: 'm3:limitation:preview-unavailable',
      source: 'M3', code: 'GOVERNANCE_PREVIEW_UNAVAILABLE',
      message: 'Governance obligations and evidence could not be assessed.',
      affects: ['all']
    }],
    metadata: { preview: true, unavailable: true }
  });
}
