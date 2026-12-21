/**
 * Forge product request helpers with the shared timeout/retry policy.
 *
 * Read calls (GET/HEAD and explicitly marked read-only searches) use the
 * default resilience policy. Writes (POST/PUT/PATCH/DELETE) are bounded
 * by the timeout but never retried automatically.
 */

import api from '@forge/api';

import {
  requestWithResilience
} from './resilient-request.js';


function isReadMethod(method) {

  const normalized = String(method || 'GET').toUpperCase();

  return normalized === 'GET' || normalized === 'HEAD';

}


export function jiraRequest({
  path,
  options = {},
  requester = null,
  idempotent,
  policy = {}
}) {

  const send = requester || ((requestPath, requestOptions) =>
    api.asUser().requestJira(requestPath, requestOptions));

  const method = options?.method || 'GET';

  return requestWithResilience(
    () => send(path, options),
    {
      ...policy,
      method,
      idempotent: idempotent === undefined ? isReadMethod(method) : idempotent
    }
  );

}


export function confluenceRequest({
  path,
  options = {},
  requester = null,
  idempotent,
  policy = {}
}) {

  const send = requester || ((requestPath, requestOptions) =>
    api.asUser().requestConfluence(requestPath, requestOptions));

  const method = options?.method || 'GET';

  return requestWithResilience(
    () => send(path, options),
    {
      ...policy,
      method,
      idempotent: idempotent === undefined ? isReadMethod(method) : idempotent
    }
  );

}


export function teamworkGraphRequest({
  query,
  variables = {},
  requester = null,
  policy = {}
}) {

  const send = requester || ((graphQuery, graphVariables) =>
    api.asUser().requestTeamworkGraph(graphQuery, graphVariables));

  // Teamwork Graph calls here are read-only GraphQL queries.
  return requestWithResilience(
    () => send(query, variables),
    {
      ...policy,
      method: 'POST',
      idempotent: true
    }
  );

}
