/**
 * Node module-resolution hooks used by the Context Discovery (M0) tests.
 *
 * The M0 adapters import `@forge/api`, which only works inside the Forge
 * runtime. These hooks redirect that import to a small in-memory stub so the
 * adapters and services can be exercised offline with scripted responses.
 */

const STUB_URL = new URL('./forge-api-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@forge/api') {
    return { url: STUB_URL, shortCircuit: true };
  }

  return nextResolve(specifier, context);
}
