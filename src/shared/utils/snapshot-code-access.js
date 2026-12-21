/**
 * Runtime hook that revalidates Bitbucket code access before a stored
 * snapshot is analysed or returned.
 *
 * The hook is registered by the application entry point so pure request
 * handlers and Rovo services stay testable without Forge/KVS imports.
 */

import {
  sanitizeSnapshotForCodeAccess
} from '../../modules/code-intelligence/utils/snapshot-sanitizer.js';


let accessChecker = null;


export function setSnapshotCodeAccessChecker(checker) {
  accessChecker = typeof checker === 'function' ? checker : null;
}


export function hasSnapshotCodeAccessChecker() {
  return typeof accessChecker === 'function';
}


export async function guardSnapshotCodeAccess(snapshot, identity, options = {}) {
  if (!snapshot?.context?.codeContext) return snapshot;
  if (!accessChecker) return snapshot;

  try {
    const access = await accessChecker(identity || {}, options);
    if (access?.allowed === true) return snapshot;
    return sanitizeSnapshotForCodeAccess(snapshot, {
      allowed: false,
      reasonCode: access?.reasonCode || 'AUTHORIZATION_REQUIRED'
    });
  } catch {
    return sanitizeSnapshotForCodeAccess(snapshot, {
      allowed: false,
      reasonCode: 'AUTHORIZATION_CHECK_FAILED'
    });
  }
}
