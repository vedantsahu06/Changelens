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


const dependencies = {
  authorizationService:
    new RovoAuthorizationService(),

  snapshotRepository:
    new SnapshotRepository({ storage: kvs }),

  contextDiscoveryService,

  repositoryAssociationRepository,

  bitbucketAuthService
};


// Existing Rovo action: analyze-code-intelligence (M0 Code Intelligence).
export const analyzeCodeIntelligenceForRovo =
  createCodeIntelligenceAction(dependencies);


// Dedicated Rovo tool for grounded Bitbucket change evidence. It reuses the
// same implementation/snapshot pipeline so there is no second agent or OAuth
// flow, while exposing a clear tool name for code-change questions.
export const getBitbucketChangeEvidenceForRovo =
  createCodeIntelligenceAction(dependencies);
