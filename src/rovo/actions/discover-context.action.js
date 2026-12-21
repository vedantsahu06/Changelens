import { kvs } from '@forge/kvs';

import {
  contextDiscoveryService
} from '../../modules/context-discovery';

import {
  SnapshotRepository
} from '../../modules/context-discovery/repositories/snapshot.repository';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  RovoEvidenceSerializer
} from '../services/evidence-serializer.service';

import {
  createContextAction
} from '../services/context-action.service';

import {
  bitbucketAuthService,
  repositoryAssociationRepository
} from '../../modules/code-intelligence/runtime';


const authorizationService =
  new RovoAuthorizationService();


const evidenceSerializer =
  new RovoEvidenceSerializer();


// Rovo action: discover-engineering-context (M0 — Context Discovery).
// The snapshot is persisted for the calling user so the Blast Radius and
// Incident Memory actions can reuse it in the same conversation.

export const discoverEngineeringContext =
  createContextAction({

    authorizationService,

    contextDiscoveryService,

    evidenceSerializer,

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    repositoryAssociationRepository,

    bitbucketAuthService

  });
