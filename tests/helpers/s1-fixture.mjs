/**
 * Shared helpers for the S1 — Mitigation Management tests.
 */

import { runAnalysis } from '../../src/orchestrator/analysis.orchestrator.js';
import { buildTracking } from '../../src/modules/mitigation-management/services/workflow-loader.service.js';
import { createSnapshot, TEST_SNAPSHOT_ID } from '../fixtures/incident-memory-snapshot.mjs';


export const NOW = Date.parse('2026-12-10T09:00:00Z');

export function persistedSnapshot() {
  return { ...createSnapshot(), persistence: { status: 'persisted', snapshotId: TEST_SNAPSHOT_ID } };
}

export function baseAnalysis(workflow = null) {
  return runAnalysis(persistedSnapshot(), { modules: ['M5'], ...(workflow ? { workflow } : {}) });
}

export function memoryStorage() {
  const values = new Map();
  return {
    values,
    async get(key) { return values.has(key) ? JSON.parse(JSON.stringify(values.get(key))) : undefined; },
    async set(key, value, options = {}) {
      if (options.keyPolicy === 'FAIL_IF_EXISTS' && values.has(key)) {
        throw new Error('KEY_ALREADY_EXISTS');
      }
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    async delete(key) { values.delete(key); }
  };
}

/** S1 workflow state for a record and live work { actionId: workStatus }. */
export function workflowFor(record, live = {}, nowIso = '2026-12-12T09:00:00Z') {
  const liveWork = new Map();
  const work = {};
  for (const item of record.items) {
    if (!item.work) continue;
    const status = live[item.actionId];
    if (status === undefined || status === 'missing') {
      work[item.actionId] = { key: item.work.issueKey, visible: false, workStatus: 'unavailable' };
      continue;
    }
    const entry = { id: item.work.issueId, key: item.work.issueKey, workStatus: status, status: status === 'done' ? 'Done' : status === 'in-progress' ? 'In Progress' : 'To Do', assignee: null, dueDate: null };
    liveWork.set(String(item.work.issueId), entry);
    liveWork.set(item.work.issueKey, entry);
    work[item.actionId] = { ...entry, visible: true };
  }
  return { S1: { record, work, tracking: buildTracking(record, liveWork), now: nowIso, warnings: [] } };
}

