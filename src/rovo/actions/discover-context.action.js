import {
  contextDiscoveryService
} from '../../modules/context-discovery';

import {
  RovoAuthorizationService
} from '../services/authorization.service';

import {
  RovoEvidenceSerializer
} from '../services/evidence-serializer.service';

import {
  createContextAction
} from '../services/context-action.service';


const authorizationService =
  new RovoAuthorizationService();


const evidenceSerializer =
  new RovoEvidenceSerializer();


export const discoverEngineeringContext =
  createContextAction({

    authorizationService,

    contextDiscoveryService,

    evidenceSerializer

  });