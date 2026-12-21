import {
  createVerificationRequestHandler
} from '../modules/verification/services/verification-request.service';

import {
  verificationRepository,
  confluenceClient,
  jiraClient,
  workflowLoader
} from '../modules/verification/runtime';


// S2 — Verification Engine.
//
// Verifications are stored once per issue in Forge KVS (shared by the
// team). Proof is checked as the current user (Jira and Confluence enforce
// who can see it). The verification state itself is returned by
// analyzeReleaseConfidence (`verification`, `mitigationAccess.canVerify`).

const handleVerificationRequest = createVerificationRequestHandler({
  verificationRepository,
  jiraClient,
  confluenceClient,
  loadWorkflow: workflowLoader
});


export function registerVerificationResolvers(resolver) {

  // Frontend usage:
  //   invoke('manageVerification', { operation, ...arguments })
  // Operations: verify, revoke, check-proof (see
  // verification-request.service).

  resolver.define(
    'manageVerification',
    handleVerificationRequest
  );

}
