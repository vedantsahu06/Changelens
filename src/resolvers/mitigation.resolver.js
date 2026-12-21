import { governanceProvider } from './governance.resolver';
import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  PostmortemSearchAdapter
} from '../modules/incident-memory/adapters/postmortem-search.adapter';

import {
  createReleaseConfidenceRequestHandler
} from '../modules/release-confidence/services/release-confidence-request.service';

import {
  planRepository,
  jiraClient
} from '../modules/mitigation-management/runtime';

// Approved plan (S1), verification (S2) and retained knowledge (S3): the
// one workflow loader every analysis uses.
import {
  workflowLoader,
  retainedOutcomesProvider
} from '../modules/knowledge-retention/runtime';

import {
  createMitigationRequestHandler
} from '../modules/mitigation-management/services/mitigation-request.service';


// S1 — Mitigation Management.
//
// The approved plan is stored once per issue in Forge KVS (shared by the
// team working on the change). Every Jira call runs as the current user,
// so Jira enforces browse, create, assign and link permissions. The
// shared instances (plan storage, Jira client, workflow loader) are in
// modules/mitigation-management/runtime.js.


// The plan an engineer approves is recomputed on the server (M2 with its
// postmortem search, then M1, M4 and M5 in one orchestrator run) and must
// match the plan the engineer reviewed. No reassessment record is written
// for this internal run.
const analyzeChange = createReleaseConfidenceRequestHandler({
  snapshotRepository: new SnapshotRepository({ storage: kvs }),
  postmortemSearchAdapter: new PostmortemSearchAdapter(),
  retainedOutcomesProvider,
  governanceProvider,
  loadWorkflow: workflowLoader
});


const handleMitigationRequest = createMitigationRequestHandler({
  planRepository,
  jiraClient,
  analyzeChange
});


export function registerMitigationResolvers(resolver) {

  // Frontend usage:
  //   invoke('manageMitigationPlan', { operation, ...arguments })
  // Operations: approve, update-item, add-actions, create-work, link-work,
  // unlink-work, withdraw, search-owners (see mitigation-request.service).
  // Plan state itself is returned by analyzeReleaseConfidence
  // (`mitigation`, `mitigationAccess`).

  resolver.define(
    'manageMitigationPlan',
    handleMitigationRequest
  );

}
