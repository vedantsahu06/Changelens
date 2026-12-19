import { governanceProvider } from '../../resolvers/governance.resolver';
import { kvs } from '@forge/kvs';

import {
  contextDiscoveryService
} from '../../modules/context-discovery';

import {
  SnapshotRepository
} from '../../modules/context-discovery/repositories/snapshot.repository';

import {
  PostmortemSearchAdapter
} from '../../modules/incident-memory/adapters/postmortem-search.adapter';

// Approved plan (S1), verification (S2) and retained knowledge (S3): the
// one workflow loader every analysis uses.
import {
  workflowLoader,
  retainedOutcomesProvider
} from '../../modules/knowledge-retention/runtime';

import {
  ReleaseAssessmentRepository
} from '../../modules/release-confidence/repositories/assessment.repository';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createReleaseConfidenceAction
} from '../services/release-confidence-action.service';


// Rovo action: assess-release-confidence (M5 — Release Confidence).

export const assessReleaseConfidenceForRovo =
  createReleaseConfidenceAction({

    authorizationService:
      new RovoAuthorizationService(),

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    assessmentRepository:
      new ReleaseAssessmentRepository({ storage: kvs }),

    contextDiscoveryService,

    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    loadWorkflow:
      workflowLoader,

    retainedOutcomesProvider,
    governanceProvider

  });
