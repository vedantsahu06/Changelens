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

// Approved plan (S1) plus its verification (S2): the one workflow
// loader every analysis uses.
import {
  workflowLoader
} from '../modules/verification/runtime';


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

    // S1: the approved mitigation plan and its tracked Jira work.
    loadWorkflow:
      workflowLoader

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
