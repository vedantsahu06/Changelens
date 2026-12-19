import { governanceProvider } from './governance.resolver';
import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  createReleaseConfidenceRequestHandler
} from '../modules/release-confidence/services/release-confidence-request.service';

import {
  ReleaseAssessmentRepository
} from '../modules/release-confidence/repositories/assessment.repository';

import {
  PostmortemSearchAdapter
} from '../modules/incident-memory/adapters/postmortem-search.adapter';

// Approved plan (S1), verification (S2) and retained knowledge (S3): the
// one workflow loader every analysis uses.
import {
  workflowLoader,
  retainedOutcomesProvider
} from '../modules/knowledge-retention/runtime';


// M5 reads the snapshot M0 persisted and assesses release readiness from
// M1, M2, M4 (and M3 once available), all computed once in one
// orchestrator run. The response also carries the M4 plan of that run, so
// the panel needs a single request for the plan and the verdict. The only
// product API call is M2's user-scoped Confluence postmortem search.

const handleReleaseConfidenceRequest =
  createReleaseConfidenceRequestHandler({

    snapshotRepository:
      new SnapshotRepository({
        storage: kvs
      }),

    assessmentRepository:
      new ReleaseAssessmentRepository({
        storage: kvs
      }),

    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    // S1 + S2 + S3: the approved mitigation plan, its tracked Jira work,
    // its verification and retained verified outcomes.
    loadWorkflow:
      workflowLoader,

    retainedOutcomesProvider,
    governanceProvider

  });


export function registerReleaseConfidenceResolvers(resolver) {

  // Frontend usage:
  //   invoke('analyzeReleaseConfidence', { snapshotId })
  // snapshotId is optional; the latest snapshot is used when omitted.
  // Returns { success, result (M5), remediation (M4), upstream }.

  resolver.define(
    'analyzeReleaseConfidence',
    handleReleaseConfidenceRequest
  );

}
