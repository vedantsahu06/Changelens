import Resolver from '@forge/resolver';

import {
  registerContextResolvers
} from './resolvers/context.resolver';


const resolver = new Resolver();

registerContextResolvers(resolver);


export const handler =
  resolver.getDefinitions();


// Rovo action handlers

export {
  discoverEngineeringContext
} from './rovo/actions/discover-context.action';