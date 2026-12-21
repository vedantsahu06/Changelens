import {
  contextDiscoveryService
} from '../modules/context-discovery';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import { kvs } from '@forge/kvs';

import {
  createContextRequestHandler,
  createLatestContextHandler
} from './context-request.service';


const snapshotRepository =
  new SnapshotRepository({
    storage: kvs
  });


import {
  repositoryAssociationRepository,
  sanitizeSnapshotForRequest
} from '../modules/code-intelligence/runtime.js';

const handleContextRequest = createContextRequestHandler({
  contextDiscoveryService,
  snapshotRepository,
  repositoryAssociationRepository
});

const handleLatestContext = createLatestContextHandler({
  snapshotRepository,
  sanitizeSnapshotForRequest
});


export function registerContextResolvers(resolver) {

  resolver.define('discoverContext', handleContextRequest);
  resolver.define('getLatestContext', handleLatestContext);

}
