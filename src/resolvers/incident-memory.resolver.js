import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import {
  createIncidentMemoryRequestHandler
} from '../modules/incident-memory';


// M2 reads the snapshots that M0 persisted in Forge key-value storage.
// It does not repeat context discovery or call product APIs itself.

const snapshotRepository =
  new SnapshotRepository({
    storage: kvs
  });


const handleIncidentMemoryRequest =
  createIncidentMemoryRequestHandler({
    snapshotRepository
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
