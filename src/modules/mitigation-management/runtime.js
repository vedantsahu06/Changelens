/**
 * Forge runtime instances for S1 — Mitigation Management.
 *
 * The resolvers and the Rovo actions share these, so the panel, Rovo and
 * the M4 / M5 analyses all read the same approved plan the same way.
 * (Tests construct the classes directly with in-memory storage and a
 * scripted Jira client instead of importing this file.)
 */

import { kvs } from '@forge/kvs';

import { MitigationPlanRepository } from './repositories/plan.repository.js';

import { JiraWorkClient } from './services/jira-work.service.js';

import { createMitigationWorkflowLoader } from './services/workflow-loader.service.js';


// One approved plan per issue, in Forge KVS.
export const planRepository = new MitigationPlanRepository({ storage: kvs });

// Jira REST calls as the current user.
export const jiraClient = new JiraWorkClient();

// Approved plan + live status of its Jira work + the user's permissions.
export const mitigationWorkflowLoader = createMitigationWorkflowLoader({
  planRepository,
  jiraClient
});
