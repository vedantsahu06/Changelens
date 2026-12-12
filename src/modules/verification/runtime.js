/**
 * Forge runtime instances for S2 — Verification Engine.
 *
 * `workflowLoader` is the one loader every analysis request uses: the
 * approved plan (S1) plus its verification (S2), so M4, M5, S1 and S2 all
 * see the same state. (Tests construct the classes directly.)
 */

import { kvs } from '@forge/kvs';

import {
  jiraClient,
  mitigationWorkflowLoader
} from '../mitigation-management/runtime.js';

import { VerificationRepository } from './repositories/verification.repository.js';

import { ConfluenceProofClient } from './services/confluence-proof.client.js';

import { createVerificationWorkflowLoader } from './services/workflow-loader.service.js';


export const verificationRepository = new VerificationRepository({ storage: kvs });

export const confluenceClient = new ConfluenceProofClient();

export { jiraClient };

export const workflowLoader = createVerificationWorkflowLoader({
  loadMitigation: mitigationWorkflowLoader,
  verificationRepository,
  jiraClient,
  confluenceClient
});
