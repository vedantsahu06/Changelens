/**
 * Assets schema mapping for M0 service dependency discovery.
 *
 * Assets object schema names, attribute names and reference type names are
 * site-specific. ChangeLens keeps the names used by the original integration
 * as a default so existing installations keep working, but every name can be
 * overridden without changing code:
 *
 *   CHANGELENS_ASSETS_SCHEMA_NAMES
 *   CHANGELENS_ASSETS_SCHEMA_IDS
 *   CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES
 *   CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES
 *   CHANGELENS_ASSETS_SCHEMA_DISCOVERY
 *   CHANGELENS_ASSETS_SCHEMA_DISCOVERY_TERMS
 *
 * Each list variable takes comma-separated values. Forge app environment
 * variables can be set per environment with `forge variables set`.
 *
 * The defaults below are not claimed to be universal Assets conventions.
 * They preserve the original ChangeLens behaviour, and schema discovery only
 * acts on schemas actually returned by the site's Assets API.
 */

// Jira Service Management service objects in Assets store their Graph service
// ID as an ARI. This is part of the service-reference format, not a
// site-specific schema name.
export const SERVICE_REFERENCE_PREFIX = 'ari:cloud:graph::service/';


export const ASSETS_ENV_KEYS = Object.freeze({
  schemaNames: 'CHANGELENS_ASSETS_SCHEMA_NAMES',
  schemaIds: 'CHANGELENS_ASSETS_SCHEMA_IDS',
  serviceIdAttributes: 'CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES',
  dependencyReferenceTypes: 'CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES',
  schemaDiscovery: 'CHANGELENS_ASSETS_SCHEMA_DISCOVERY',
  schemaDiscoveryTerms: 'CHANGELENS_ASSETS_SCHEMA_DISCOVERY_TERMS'
});


export const DEFAULT_ASSETS_MAPPING = Object.freeze({
  schemaNames: Object.freeze(['a_software_registry']),
  schemaIds: Object.freeze([]),
  serviceIdAttributeNames: Object.freeze(['a_service_id']),
  dependencyReferenceTypeNames: Object.freeze(['a_depends_on']),
  discovery: Object.freeze({
    enabled: true,
    // A discovered schema must contain all of these terms in its name or key.
    // This is deliberately narrow so ChangeLens does not guess unrelated
    // schemas such as HR or Facilities.
    nameTerms: Object.freeze(['software', 'registry']),
    maxCandidates: 3
  })
});


function trimToText(value) {
  return typeof value === 'string' ? value.trim() : '';
}


function parseList(value, maxItems = 20, maxLength = 200) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');

  const seen = new Set();
  const result = [];

  for (const entry of raw) {
    const text = trimToText(String(entry ?? '')).slice(0, maxLength);

    if (!text || seen.has(text.toLowerCase())) continue;

    seen.add(text.toLowerCase());
    result.push(text);

    if (result.length >= maxItems) break;
  }

  return result;
}


function envList(env, key) {
  const raw = env?.[key];

  if (raw === undefined || raw === null) return null;

  return parseList(raw);
}


function parseBoolean(value, fallback) {
  const text = trimToText(String(value ?? '')).toLowerCase();

  if (text === 'true' || text === '1' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'no') return false;

  return fallback;
}


function normalizeDiscovery(overrides = {}, env = {}, base = DEFAULT_ASSETS_MAPPING.discovery) {
  const termSource =
    overrides.nameTerms !== undefined
      ? overrides.nameTerms
      : envList(env, ASSETS_ENV_KEYS.schemaDiscoveryTerms) ?? base.nameTerms;

  const nameTerms = parseList(termSource);

  const requestedMax = Number(overrides.maxCandidates ?? base.maxCandidates);
  const maxCandidates = Number.isFinite(requestedMax)
    ? Math.max(1, Math.min(10, Math.floor(requestedMax)))
    : base.maxCandidates;

  return Object.freeze({
    enabled: parseBoolean(
      overrides.enabled ?? env?.[ASSETS_ENV_KEYS.schemaDiscovery],
      base.enabled
    ),
    nameTerms: Object.freeze(nameTerms),
    maxCandidates
  });
}


/**
 * Resolves the effective Assets mapping. Explicit constructor options win
 * over environment variables, which win over the documented defaults.
 */
export function resolveAssetsMapping(overrides = {}, { env = process.env } = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' ? overrides : {};
  const environment = env && typeof env === 'object' ? env : {};

  const envSchemaNames = envList(environment, ASSETS_ENV_KEYS.schemaNames);
  const envSchemaIds = envList(environment, ASSETS_ENV_KEYS.schemaIds);

  // If an operator sets only schema IDs, do not keep trying the default name.
  const envSelectedBySelector = envSchemaIds !== null && envSchemaNames === null;

  let schemaNames =
    envSchemaNames !== null
      ? envSchemaNames
      : envSelectedBySelector
        ? []
        : [...DEFAULT_ASSETS_MAPPING.schemaNames];

  let schemaIds = envSchemaIds !== null ? envSchemaIds : [];

  const overrideHasNames = safeOverrides.schemaNames !== undefined;
  const overrideHasIds = safeOverrides.schemaIds !== undefined;

  if (overrideHasNames || overrideHasIds) {
    schemaNames = overrideHasNames ? parseList(safeOverrides.schemaNames) : [];
    schemaIds = overrideHasIds ? parseList(safeOverrides.schemaIds) : [];
  }

  const envServiceAttributes = envList(environment, ASSETS_ENV_KEYS.serviceIdAttributes);
  const envReferenceTypes = envList(environment, ASSETS_ENV_KEYS.dependencyReferenceTypes);

  const serviceIdAttributeNames = parseList(
    safeOverrides.serviceIdAttributeNames ??
      safeOverrides.serviceIdAttributes ??
      envServiceAttributes ??
      DEFAULT_ASSETS_MAPPING.serviceIdAttributeNames
  );

  const dependencyReferenceTypeNames = parseList(
    safeOverrides.dependencyReferenceTypeNames ??
      safeOverrides.dependencyReferenceTypes ??
      envReferenceTypes ??
      DEFAULT_ASSETS_MAPPING.dependencyReferenceTypeNames
  );

  const discovery = normalizeDiscovery(
    safeOverrides.discovery && typeof safeOverrides.discovery === 'object'
      ? safeOverrides.discovery
      : {},
    environment,
    DEFAULT_ASSETS_MAPPING.discovery
  );

  return Object.freeze({
    schemaNames: Object.freeze(schemaNames),
    schemaIds: Object.freeze(schemaIds),
    serviceIdAttributeNames: Object.freeze(serviceIdAttributeNames),
    dependencyReferenceTypeNames: Object.freeze(dependencyReferenceTypeNames),
    discovery
  });
}


/**
 * Escapes a value for use inside an AQL double-quoted string. Backslashes
 * and double quotes are escaped; no other AQL syntax is constructed from
 * user input here.
 */
export function quoteAqlString(value) {
  const text = String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${text}"`;
}


/**
 * Builds the AQL snippet that limits an object query to one schema selector
 * (an object schema name, key or numeric ID).
 */
export function buildSchemaAql(selector) {
  return `objectSchema = ${quoteAqlString(selector)}`;
}


export function configuredSchemaSelectors(mapping) {
  const selectors = [];

  const add = (kind, values) => {
    for (const raw of values || []) {
      const value = trimToText(String(raw ?? ''));
      if (!value) continue;
      if (selectors.some(item => item.value.toLowerCase() === value.toLowerCase())) continue;
      selectors.push({ kind, value });
    }
  };

  add('name', mapping?.schemaNames || []);
  add('id', mapping?.schemaIds || []);

  return selectors;
}


export function normalizeLabel(value) {
  return trimToText(String(value ?? '')).toLowerCase();
}


export function matchesConfiguredNames(value, names) {
  const candidate = normalizeLabel(value);
  if (!candidate) return false;

  return (names || []).some(name => normalizeLabel(name) === candidate);
}
