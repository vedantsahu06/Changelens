import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  createIncidentMemoryRequestHandler
} from '../modules/incident-memory';

import {
  PostmortemSearchAdapter
} from '../modules/incident-memory/adapters/postmortem-search.adapter';

import {
  ResolutionKnowledgeRepository
} from '../modules/incident-memory/repositories/resolution-knowledge.repository';

import {
  retainedOutcomesProvider
} from '../modules/knowledge-retention/runtime';


// M2 reads the snapshots that M0 persisted in Forge key-value storage.
// It does not repeat context discovery. Its only product API call is a
// bounded, user-scoped Confluence search for relevant postmortems.

const snapshotRepository =
  new SnapshotRepository({
    storage: kvs
  });


const handleIncidentMemoryRequest =
  createIncidentMemoryRequestHandler({

    snapshotRepository,

    // Finds postmortems that mention relevant incidents (as the user).
    postmortemSearchAdapter:
      new PostmortemSearchAdapter(),

    // Stores the Resolution Knowledge Graph per user and issue.
    knowledgeRepository:
      new ResolutionKnowledgeRepository({
        storage: kvs
      }),

    // S3 retained verified outcomes, filtered for this user's Jira access.
    retainedOutcomesProvider

  });


export function registerIncidentMemoryResolvers(resolver) {

  // Frontend usage:
  //   invoke('analyzeIncidentMemory', { snapshotId })
  // snapshotId is optional; the latest snapshot is used when omitted.

  resolver.define(
    'analyzeIncidentMemory',
    handleIncidentMemoryRequest
  );

}
