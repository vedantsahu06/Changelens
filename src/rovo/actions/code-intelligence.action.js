import { kvs } from '@forge/kvs';

import {
  contextDiscoveryService
} from '../../modules/context-discovery';

import {
  SnapshotRepository
} from '../../modules/context-discovery/repositories/snapshot.repository';

import {
  bitbucketAuthService,
  repositoryAssociationRepository
} from '../../modules/code-intelligence/runtime';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createCodeIntelligenceAction
} from '../services/code-intelligence-action.service';


// Rovo action: analyze-code-intelligence (M0 Code Intelligence, read only).

export const analyzeCodeIntelligenceForRovo =
  createCodeIntelligenceAction({

    authorizationService:
      new RovoAuthorizationService(),

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    contextDiscoveryService,

    repositoryAssociationRepository,

    bitbucketAuthService

  });
