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
  createBlastRadiusAction
} from '../services/blast-radius-action.service';


// Rovo action: analyze-blast-radius (M1 — Blast Radius).

export const analyzeBlastRadiusForRovo =
  createBlastRadiusAction({

    authorizationService:
      new RovoAuthorizationService(),

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    contextDiscoveryService

  });
