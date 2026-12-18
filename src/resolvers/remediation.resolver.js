import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  createRemediationRequestHandler
} from '../modules/remediation/services/remediation-request.service';

import {
  PostmortemSearchAdapter
} from '../modules/incident-memory/adapters/postmortem-search.adapter';

// S1 + S2 + S3: approved mitigation plan, verification and retained
// verified outcomes.
import {
  workflowLoader,
  retainedOutcomesProvider
} from '../modules/knowledge-retention/runtime';

// M3: Persisted governance state.
import {
  governanceRequests
} from './governance.resolver';


// M4 reads the snapshot M0 persisted and plans remediation from M1 and M2
// (and M3 once it is available). It makes no product API calls of its
// own; the only one is M2's user-scoped Confluence postmortem search.
// The Resolution Knowledge Graph is persisted by the M2 resolver, so it
// is not written again here.

const handleRemediationRequest =
  createRemediationRequestHandler({

    snapshotRepository:
      new SnapshotRepository({
        storage: kvs
      }),

    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    // S1 + S2 + S3: approved plan, tracked verification work and
    // retained verified outcomes.
    loadWorkflow:
      workflowLoader,

    retainedOutcomesProvider,

    // M3: Governance state, filtered according to user access.
    governanceProvider: (request, snapshotId) =>
      governanceRequests.moduleResultFor(request, snapshotId)

  });


export function registerRemediationResolvers(resolver) {

  // Frontend usage:
  //   invoke('analyzeRemediation', { snapshotId })
  // snapshotId is optional; the latest snapshot is used when omitted.

  resolver.define(
    'analyzeRemediation',
    handleRemediationRequest
  );

}
