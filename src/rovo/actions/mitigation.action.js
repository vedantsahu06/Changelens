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

import {
  createReleaseConfidenceRequestHandler
} from '../../modules/release-confidence/services/release-confidence-request.service';

import {
  planRepository,
  jiraClient
} from '../../modules/mitigation-management/runtime';

// Approved plan (S1), verification (S2) and retained knowledge (S3): the
// one workflow loader every analysis uses.
import {
  workflowLoader,
  retainedOutcomesProvider
} from '../../modules/knowledge-retention/runtime';

import {
  createMitigationRequestHandler
} from '../../modules/mitigation-management/services/mitigation-request.service';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createGetMitigationPlanAction,
  createTrackMitigationWorkAction
} from '../services/mitigation-action.service';


const snapshotRepository = new SnapshotRepository({ storage: kvs });

const postmortemSearchAdapter = new PostmortemSearchAdapter();


// Rovo action: get-mitigation-plan (S1, read only).

export const getMitigationPlanForRovo =
  createGetMitigationPlanAction({
    authorizationService: new RovoAuthorizationService(),
    snapshotRepository,
    contextDiscoveryService,
    postmortemSearchAdapter,
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow: workflowLoader
  });


// Rovo action: track-mitigation-work (S1, creates Jira work for the
// approved plan only; Rovo asks the user to confirm before it runs).

export const trackMitigationWorkForRovo =
  createTrackMitigationWorkAction({
    authorizationService: new RovoAuthorizationService(),
    planRepository,
    mitigationHandler: createMitigationRequestHandler({
      planRepository,
      jiraClient,
      analyzeChange: createReleaseConfidenceRequestHandler({
        snapshotRepository,
        postmortemSearchAdapter,
        retainedOutcomesProvider,
        governanceProvider,
        loadWorkflow: workflowLoader
      })
    })
  });
