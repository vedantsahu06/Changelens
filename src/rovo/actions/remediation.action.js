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
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createRemediationAction
} from '../services/remediation-action.service';


// Rovo action: analyze-remediation (M4 — Remediation Intelligence).

export const analyzeRemediationForRovo =
  createRemediationAction({

    authorizationService:
      new RovoAuthorizationService(),

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    contextDiscoveryService,

    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    loadWorkflow:
      workflowLoader,

    retainedOutcomesProvider,
    governanceProvider

  });
