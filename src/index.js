import Resolver from '@forge/resolver';

import {
  registerContextResolvers
} from './resolvers/context.resolver';

import {
  registerIncidentMemoryResolvers
} from './resolvers/incident-memory.resolver';

import {
  registerRemediationResolvers
} from './resolvers/remediation.resolver';

import {
  registerGovernanceResolvers
} from './resolvers/governance.resolver';


const resolver = new Resolver();

registerContextResolvers(resolver);

// M2 — Incident Memory analysis of the persisted M0 snapshot.
registerIncidentMemoryResolvers(resolver);

// M4 — Remediation Intelligence (prioritised mitigation plan).
registerRemediationResolvers(resolver);

// M3 — Change Governance (obligations, evidence, waivers, mitigation tasks).
registerGovernanceResolvers(resolver);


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

export {
  analyzeRemediationForRovo
} from './rovo/actions/remediation.action';
