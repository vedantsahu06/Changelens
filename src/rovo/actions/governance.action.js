import { kvs } from '@forge/kvs';
import { contextDiscoveryService } from '../../modules/context-discovery';
import { SnapshotRepository } from '../../modules/context-discovery/repositories/snapshot.repository';
import { governanceRequests } from '../../resolvers/governance.resolver';
import { RovoAuthorizationService } from '../services/authorization.service';
import { createGovernanceAction } from '../services/governance-action.service';

export const analyzeGovernanceForRovo = createGovernanceAction({
  authorizationService: new RovoAuthorizationService(),
  snapshotRepository: new SnapshotRepository({ storage: kvs }),
  contextDiscoveryService,
  requestHandler: governanceRequests.handlerFor('previewGovernance')
});
