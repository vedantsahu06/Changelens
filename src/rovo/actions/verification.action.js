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
  workflowLoader,
  retainedOutcomesProvider
} from '../../modules/knowledge-retention/runtime';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createGetVerificationStatusAction
} from '../services/verification-action.service';


// Rovo action: get-verification-status (S2, read only).

export const getVerificationStatusForRovo =
  createGetVerificationStatusAction({
    authorizationService: new RovoAuthorizationService(),
    snapshotRepository: new SnapshotRepository({ storage: kvs }),
    contextDiscoveryService,
    postmortemSearchAdapter: new PostmortemSearchAdapter(),
    retainedOutcomesProvider,
    governanceProvider,
    loadWorkflow: workflowLoader
  });
