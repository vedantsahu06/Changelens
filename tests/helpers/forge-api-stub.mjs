/**
 * Minimal stand-in for `@forge/api` used by the M0 tests.
 *
 * Every product request is routed to `globalThis.__forgeHandler`, a function
 * the test installs to return scripted responses. Requests are recorded in
 * `globalThis.__forgeRequests` so tests can assert on what was called.
 */

function toPath(value) {
  return typeof value === 'string' ? value : value?.value ?? String(value);
}

/**
 * Mirrors the `route` tagged template: interpolated values are URI-encoded
 * the same way Forge encodes them, so paths in assertions look realistic.
 */
export function route(strings, ...values) {
  let path = strings[0];

  values.forEach((value, index) => {
    path += encodeURIComponent(String(value)) + strings[index + 1];
  });

  return { value: path };
}

export function assumeTrustedRoute(path) {
  return { value: path };
}

function respond(product, path, options = {}) {
  globalThis.__forgeRequests = globalThis.__forgeRequests || [];
  globalThis.__forgeRequests.push({ product, path, options });

  const handler = globalThis.__forgeHandler;

  if (!handler) {
    throw new Error(`No Forge handler installed for ${product} ${path}`);
  }

  return handler({ product, path, options });
}

const requester = {
  requestJira: async (path, options) => respond('jira', toPath(path), options),

  requestConfluence: async (path, options) =>
    respond('confluence', toPath(path), options),

  requestTeamworkGraph: async (query, variables) =>
    respond('graph', 'graphql', { query, variables })
};

const api = {
  asUser: () => requester,
  asApp: () => requester
};

export default api;
