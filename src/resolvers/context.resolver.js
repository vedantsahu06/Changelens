import {
  contextDiscoveryService
} from '../modules/context-discovery';

import {
  SnapshotRepository
} from '../modules/context-discovery/repositories/snapshot.repository';

import { kvs } from '@forge/kvs';

import {
  createContextRequestHandler
} from './context-request.service';


const snapshotRepository =
  new SnapshotRepository({
    storage: kvs
  });


import {
  repositoryAssociationRepository
} from '../modules/code-intelligence/runtime.js';

const handleContextRequest = createContextRequestHandler({
  contextDiscoveryService,
  snapshotRepository,
  repositoryAssociationRepository
});


export function registerContextResolvers(resolver) {

  resolver.define('discoverContext', handleContextRequest);

}
