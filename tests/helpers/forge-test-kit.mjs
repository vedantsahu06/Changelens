/**
 * Shared helpers for the M0 tests: installs the `@forge/api` stub hooks and
 * offers small builders for scripted HTTP responses.
 */

import { register } from 'node:module';

register('./forge-stub-hooks.mjs', import.meta.url);

/** Builds a fetch-like response object with JSON and text accessors. */
export function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

/**
 * Installs a request handler. `routes` is a list of [matcher, responder]
 * pairs; the first matcher (string prefix or RegExp) that matches the
 * request path and returns a value wins. Unmatched requests return 404.
 */
export function installForge(routes) {
  globalThis.__forgeRequests = [];

  globalThis.__forgeHandler = async request => {
    for (const [matcher, responder] of routes) {
      const matches =
        typeof matcher === 'string'
          ? request.path.startsWith(matcher)
          : matcher.test(request.path);

      if (matches) {
        const result =
          typeof responder === 'function'
            ? await responder(request)
            : responder;

        // A responder may return undefined to pass the request on to the
        // next matching route.
        if (result === undefined) continue;

        return result?.ok === undefined ? jsonResponse(result) : result;
      }
    }

    return jsonResponse({ message: 'not found' }, 404);
  };

  return globalThis.__forgeRequests;
}

export function forgeRequests() {
  return globalThis.__forgeRequests || [];
}
