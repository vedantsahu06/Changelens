import Resolver from '@forge/resolver';

import {
  registerContextResolvers
} from './resolvers/context.resolver';

import {
  registerIncidentMemoryResolvers
} from './resolvers/incident-memory.resolver';


const resolver = new Resolver();

registerContextResolvers(resolver);

// M2 — Incident Memory analysis of the persisted M0 snapshot.
registerIncidentMemoryResolvers(resolver);


export const handler =
  resolver.getDefinitions();


// Rovo action handlers

export {
  discoverEngineeringContext
} from './rovo/actions/discover-context.action';

export {
  analyzeIncidentMemoryForRovo
} from './rovo/actions/incident-memory.action';

export {
  analyzeBlastRadiusForRovo
} from './rovo/actions/blast-radius.action';
