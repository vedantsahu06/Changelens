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

import {
  registerReleaseConfidenceResolvers
} from './resolvers/release-confidence.resolver';

import {
  registerMitigationResolvers
} from './resolvers/mitigation.resolver';

import {
  registerVerificationResolvers
} from './resolvers/verification.resolver';

import {
  registerKnowledgeResolvers
} from './resolvers/knowledge.resolver';

import {
  registerCodeIntelligenceResolvers
} from './resolvers/code-intelligence.resolver';

import { kvs } from '@forge/kvs';

import {
  SnapshotRepository
} from './modules/context-discovery/repositories/snapshot.repository';

import {
  bitbucketAuthService,
  repositoryAssociationRepository,
  checkBitbucketCodeAccess
} from './modules/code-intelligence/runtime';

import {
  setSnapshotCodeAccessChecker
} from './shared/utils/snapshot-code-access';

setSnapshotCodeAccessChecker(checkBitbucketCodeAccess);


const resolver = new Resolver();

registerContextResolvers(resolver);

// M2 — Incident Memory analysis of the persisted M0 snapshot.
registerIncidentMemoryResolvers(resolver);

// M4 — Remediation Intelligence (prioritised mitigation plan).
registerRemediationResolvers(resolver);

// M3 — Change Governance (obligations, evidence, waivers, mitigation tasks).
registerGovernanceResolvers(resolver);

// M5 — Release Confidence (readiness verdict; also returns the M4 plan).
registerReleaseConfidenceResolvers(resolver);

// S1 — Mitigation Management (approve the plan, create and track Jira work).
registerMitigationResolvers(resolver);

// S2 — Verification Engine (record verification with proof).
registerVerificationResolvers(resolver);

// S3 — Knowledge Retention (retain verified outcomes and lessons).
registerKnowledgeResolvers(resolver);

// M0 Bitbucket Code Intelligence: connection, repository associations and
// read-only code context access.
registerCodeIntelligenceResolvers(resolver, {
  authService: bitbucketAuthService,
  associationRepository: repositoryAssociationRepository,
  snapshotRepository: new SnapshotRepository({ storage: kvs })
});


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
  analyzeGovernanceForRovo
} from './rovo/actions/governance.action';

export {
  analyzeRemediationForRovo
} from './rovo/actions/remediation.action';

export {
  assessReleaseConfidenceForRovo
} from './rovo/actions/release-confidence.action';

export {
  getMitigationPlanForRovo,
  trackMitigationWorkForRovo
} from './rovo/actions/mitigation.action';

export {
  getVerificationStatusForRovo
} from './rovo/actions/verification.action';

export {
  getRetainedKnowledgeForRovo
} from './rovo/actions/knowledge.action';

export {
  analyzeCodeIntelligenceForRovo,
  getBitbucketChangeEvidenceForRovo
} from './rovo/actions/code-intelligence.action';
