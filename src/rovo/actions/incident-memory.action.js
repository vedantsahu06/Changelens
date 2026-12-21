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
  ResolutionKnowledgeRepository
} from '../../modules/incident-memory/repositories/resolution-knowledge.repository';

import {
  retainedOutcomesProvider
} from '../../modules/knowledge-retention/runtime';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  createIncidentMemoryAction
} from '../services/incident-memory-action.service';


// Rovo action: analyze-incident-memory (M2 — Incident Memory).

export const analyzeIncidentMemoryForRovo =
  createIncidentMemoryAction({

    authorizationService:
      new RovoAuthorizationService(),

    snapshotRepository:
      new SnapshotRepository({ storage: kvs }),

    contextDiscoveryService,

    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    knowledgeRepository:
      new ResolutionKnowledgeRepository({ storage: kvs }),

    retainedOutcomesProvider

  });
