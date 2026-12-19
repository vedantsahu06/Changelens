import { route } from '@forge/api';

import { jiraRequest } from '../../../shared/utils/forge-request.js';
import {
  ASSETS_ENV_KEYS,
  configuredSchemaSelectors,
  buildSchemaAql,
  normalizeLabel,
  resolveAssetsMapping
} from '../config/assets.config.js';


function createAssetsError(message, status, code) {
  const error = new Error(message);
  error.code = code;

  if (status !== undefined && status !== null) {
    error.status = Number(status);
  }

  return error;
}


function describeRequestFailure(prefix, status) {
  const code = Number(status);

  if (code === 401 || code === 403) {
    return `${prefix}: access denied (HTTP ${code})`;
  }

  if (code === 404) {
    return `${prefix}: resource not found (HTTP 404)`;
  }

  if (code === 429) {
    return `${prefix}: rate limited (HTTP 429)`;
  }

  if (code >= 500) {
    return `${prefix}: temporarily unavailable (HTTP ${code})`;
  }

  return `${prefix}: HTTP ${code}`;
}


function isTerminalError(error) {
  const status = Number(error?.status);
  return status === 401 || status === 403 || status === 429 || status >= 500;
}


function emptyData() {
  return { values: [], objectTypeAttributes: [] };
}


function entryCount(data) {
  if (Array.isArray(data?.values)) return data.values.length;
  if (Array.isArray(data?.objectEntries)) return data.objectEntries.length;
  return 0;
}


function schemaIdentity(schema) {
  return normalizeLabel([schema?.id, schema?.name, schema?.objectSchemaKey].filter(Boolean).join('|'));
}


function schemaDisplayName(schema) {
  return String(
    schema?.name ||
    schema?.displayName ||
    schema?.objectSchemaKey ||
    schema?.id ||
    'unnamed schema'
  ).slice(0, 80);
}


function schemaLabels(schema) {
  return [
    schema?.id,
    schema?.name,
    schema?.displayName,
    schema?.objectSchemaKey
  ]
    .filter(value => value !== undefined && value !== null && String(value).trim())
    .map(value => normalizeLabel(value));
}


function matchesSelectors(schema, selectors) {
  if (!selectors.length) return false;

  const labels = new Set(schemaLabels(schema));

  return selectors.some(selector => labels.has(normalizeLabel(selector.value)));
}


function matchesDiscoveryTerms(schema, terms) {
  if (!terms.length) return false;

  const text = [
    schema?.name,
    schema?.displayName,
    schema?.objectSchemaKey
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!text) return false;

  return terms.every(term => text.includes(normalizeLabel(term)));
}


function availableSchemaNames(schemas) {
  const names = schemas
    .map(schemaDisplayName)
    .filter(Boolean)
    .slice(0, 5);

  return names.length ? names.join(', ') : 'none';
}


export class AssetsAdapter {

  constructor({ mapping = {}, requester = null, env = process.env } = {}) {

    // The mapping is resolved once so discovery and the dependency mapping
    // service use the same schema and attribute names.
    this.mapping = resolveAssetsMapping(mapping, { env });
    this.requester = requester;

  }


  async request(path, options = {}, idempotent) {

    return jiraRequest({
      path,
      options,
      requester: this.requester,
      idempotent
    });

  }


  async readJson(response, prefix) {

    try {
      return await response.json();
    } catch {
      throw createAssetsError(
        `${prefix} returned a malformed response.`,
        response.status,
        'ASSETS_MALFORMED_RESPONSE'
      );
    }

  }


  async getWorkspaces() {

    const response = await this.request(
      route`/rest/servicedeskapi/assets/workspace`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      }
    );

    if (!response.ok) {
      throw createAssetsError(
        describeRequestFailure('Workspace discovery failed', response.status),
        response.status,
        'ASSETS_WORKSPACE_FAILED'
      );
    }

    const data = await this.readJson(response, 'Assets workspace discovery');

    if (data?.values === undefined) {
      if (data && typeof data === 'object') return [];
      throw createAssetsError(
        'Assets workspace discovery returned a malformed response.',
        response.status,
        'ASSETS_MALFORMED_RESPONSE'
      );
    }

    if (!Array.isArray(data.values)) {
      throw createAssetsError(
        'Assets workspace discovery returned a malformed response.',
        response.status,
        'ASSETS_MALFORMED_RESPONSE'
      );
    }

    return data.values.filter(workspace => workspace && typeof workspace === 'object');

  }


  async listObjectSchemas(workspaceId) {

    const response = await this.request(
      route`/jsm/assets/workspace/${workspaceId}/v1/objectschema/list?startAt=0&maxResults=50`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      }
    );

    if (!response.ok) {
      throw createAssetsError(
        describeRequestFailure('Assets schema discovery failed', response.status),
        response.status,
        'ASSETS_SCHEMA_DISCOVERY_FAILED'
      );
    }

    const data = await this.readJson(response, 'Assets schema discovery');

    const values =
      Array.isArray(data?.values)
        ? data.values
        : Array.isArray(data)
          ? data
          : null;

    if (!values) {
      throw createAssetsError(
        'Assets schema discovery returned a malformed response.',
        response.status,
        'ASSETS_MALFORMED_RESPONSE'
      );
    }

    return values.filter(schema => schema && typeof schema === 'object');

  }


  async queryObjects(workspaceId, query) {

    const response = await this.request(
      route`/jsm/assets/workspace/${workspaceId}/v1/object/aql?startAt=0&maxResults=50&includeAttributes=true`,
      {
        method: 'POST',

        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },

        body: JSON.stringify({
          qlQuery: query
        })
      },
      true
    );

    if (!response.ok) {
      throw createAssetsError(
        describeRequestFailure('Assets query failed', response.status),
        response.status,
        'ASSETS_QUERY_FAILED'
      );
    }

    const data = await this.readJson(response, 'Assets object query');

    if (!data || typeof data !== 'object') {
      throw createAssetsError(
        'Assets object query returned a malformed response.',
        response.status,
        'ASSETS_MALFORMED_RESPONSE'
      );
    }

    return data;

  }


  async discoverSoftwareRegistry() {

    const workspaces = await this.getWorkspaces();

    if (workspaces.length === 0) return [];

    const results = [];

    for (const workspace of workspaces) {

      const workspaceId = String(workspace?.workspaceId || '').trim();

      if (!workspaceId) {
        results.push({
          workspaceId: null,
          data: emptyData(),
          diagnostics: ['An Assets workspace entry did not include a workspaceId.']
        });
        continue;
      }

      results.push(await this.discoverWorkspace(workspaceId));

    }

    return results;

  }


  configuredSelectorHint(selectors) {

    const text = selectors.length
      ? selectors.map(selector => `"${selector.value.slice(0, 80)}"`).join(', ')
      : 'none';

    return `Configured Assets schema selector(s): ${text}. Set ${ASSETS_ENV_KEYS.schemaNames} or ${ASSETS_ENV_KEYS.schemaIds} to the schema name or ID used on this site.`;

  }


  async discoverWorkspace(workspaceId) {

    const diagnostics = [];
    const queryCache = new Map();
    const selectors = configuredSchemaSelectors(this.mapping);

    const querySchema = async identifier => {

      const value = String(identifier ?? '').trim();
      if (!value) return { data: emptyData(), identifier: value };

      const cacheKey = normalizeLabel(value);
      if (queryCache.has(cacheKey)) return queryCache.get(cacheKey);

      let outcome;

      try {
        const data = await this.queryObjects(workspaceId, buildSchemaAql(value));
        outcome = { data, identifier: value };
      } catch (error) {
        outcome = { error, identifier: value };
      }

      queryCache.set(cacheKey, outcome);
      return outcome;

    };

    let configuredEmpty = null;
    let configuredError = null;

    // 1. Try the configured schema selectors first. This preserves existing
    // behaviour and avoids extra API calls when the site uses the defaults.
    for (const selector of selectors) {

      const outcome = await querySchema(selector.value);

      if (outcome.data && entryCount(outcome.data) > 0) {
        return {
          workspaceId,
          data: outcome.data,
          diagnostics,
          schema: {
            identifier: selector.value,
            source: 'configured',
            matchedBy: selector.kind
          }
        };
      }

      if (outcome.error) {
        if (isTerminalError(outcome.error)) {
          diagnostics.push(
            `${outcome.error.message}. ${this.configuredSelectorHint(selectors)}`
          );
          return { workspaceId, data: emptyData(), diagnostics };
        }

        configuredError = configuredError || outcome.error;
        continue;
      }

      configuredEmpty = configuredEmpty || outcome;
    }

    if (!this.mapping.discovery.enabled) {

      if (configuredEmpty) {
        return {
          workspaceId,
          data: configuredEmpty.data,
          diagnostics,
          schema: { identifier: configuredEmpty.identifier, source: 'configured' }
        };
      }

      if (configuredError) diagnostics.push(configuredError.message);

      diagnostics.push(
        `Assets schema discovery is disabled and no configured selector returned objects. ${this.configuredSelectorHint(selectors)}`
      );

      return { workspaceId, data: emptyData(), diagnostics };

    }

    // 2. Ask Assets for the accessible schema list and use only names/IDs
    // that the site actually returned. This is bounded and never guesses a
    // different schema name when discovery is denied or ambiguous.
    let schemas;

    try {
      schemas = await this.listObjectSchemas(workspaceId);
    } catch (error) {
      if (configuredError && configuredError.message !== error.message) {
        diagnostics.push(configuredError.message);
      }

      diagnostics.push(
        `${error.message}. ${this.configuredSelectorHint(selectors)}`
      );

      return {
        workspaceId,
        data: configuredEmpty?.data || emptyData(),
        diagnostics
      };
    }

    const queryCandidate = async schema => {

      const primary = String(
        schema.name || schema.displayName || schema.objectSchemaKey || schema.id || ''
      ).trim();

      const alternate = String(schema.id ?? '').trim();

      const identifiers = [primary];

      if (alternate && alternate !== primary) identifiers.push(alternate);

      let lastOutcome = null;

      for (const identifier of identifiers) {
        const outcome = await querySchema(identifier);

        if (outcome.error) {
          lastOutcome = outcome;
          if (isTerminalError(outcome.error)) return outcome;
          continue;
        }

        lastOutcome = outcome;

        if (entryCount(outcome.data) > 0) return outcome;
      }

      return lastOutcome || { data: emptyData(), identifier: primary };

    };

    const exactMatches = schemas.filter(schema => matchesSelectors(schema, selectors));

    let exactEmpty = null;

    // 3. If a listed schema matches a configured selector, query using the
    // actual listed schema name/ID. This covers sites where the configured
    // alias is a schema key that AQL does not accept directly.
    for (const schema of exactMatches.slice(0, this.mapping.discovery.maxCandidates)) {

      const outcome = await queryCandidate(schema);

      if (outcome.data && entryCount(outcome.data) > 0) {
        return {
          workspaceId,
          data: outcome.data,
          diagnostics,
          schema: {
            identifier: outcome.identifier,
            source: 'configured-schema-list',
            schemaName: schemaDisplayName(schema),
            schemaId: schema.id !== undefined ? String(schema.id) : null
          }
        };
      }

      if (outcome.error) {
        if (isTerminalError(outcome.error)) {
          diagnostics.push(
            `${outcome.error.message}. ${this.configuredSelectorHint(selectors)}`
          );
          return { workspaceId, data: emptyData(), diagnostics };
        }

        diagnostics.push(outcome.error.message);
        continue;
      }

      exactEmpty = exactEmpty || outcome;

      // A schema listing can report a non-zero object count while the AQL
      // query returns no rows (for example a permission or schema filter).
      // Surface that rather than reporting a clean empty result.
      const count = Number(schema.objectCount);

      if (Number.isFinite(count) && count > 0) {
        diagnostics.push(
          `Assets object schema "${schemaDisplayName(schema)}" reported ${count} objects but returned no entries.`
        );
      }

    }

    if (exactEmpty) {
      return {
        workspaceId,
        data: exactEmpty.data,
        diagnostics,
        schema: {
          identifier: exactEmpty.identifier,
          source: 'configured-schema-list'
        }
      };
    }

    // 4. Fall back to a narrow name heuristic that requires every configured
    // discovery term. The schema name still comes from the live Assets list.
    const exactIds = new Set(exactMatches.map(schemaIdentity));
    const semanticMatches = schemas.filter(schema =>
      !exactIds.has(schemaIdentity(schema)) &&
      matchesDiscoveryTerms(schema, this.mapping.discovery.nameTerms)
    );

    const matchedSchemas = [];

    for (const schema of semanticMatches.slice(0, this.mapping.discovery.maxCandidates)) {

      const outcome = await queryCandidate(schema);

      if (outcome.error) {
        if (isTerminalError(outcome.error)) {
          diagnostics.push(
            `${outcome.error.message}. ${this.configuredSelectorHint(selectors)}`
          );
          return { workspaceId, data: emptyData(), diagnostics };
        }

        diagnostics.push(outcome.error.message);
        continue;
      }

      if (outcome.data && entryCount(outcome.data) > 0) {
        matchedSchemas.push({ schema, outcome });
      }

    }

    if (matchedSchemas.length > 0) {

      const selected = matchedSchemas[0];

      if (matchedSchemas.length > 1) {
        diagnostics.push(
          `Multiple Assets schemas matched the discovery terms (${matchedSchemas
            .map(item => `"${schemaDisplayName(item.schema)}"`)
            .join(', ')}). Using "${schemaDisplayName(selected.schema)}". ` +
          this.configuredSelectorHint(selectors)
        );
      }

      return {
        workspaceId,
        data: selected.outcome.data,
        diagnostics,
        schema: {
          identifier: selected.outcome.identifier,
          source: 'discovered',
          schemaName: schemaDisplayName(selected.schema),
          schemaId: selected.schema.id !== undefined ? String(selected.schema.id) : null
        }
      };

    }

    // 5. No schema produced objects. Return explicit diagnostics with the
    // available schema names (never the raw response body) so an operator
    // can configure the right mapping.
    if (configuredEmpty) {
      diagnostics.push(
        `Configured Assets schema selector(s) returned no objects and did not match an accessible object schema. ` +
        `Available schemas: ${availableSchemaNames(schemas)}. ` +
        this.configuredSelectorHint(selectors)
      );
      return { workspaceId, data: configuredEmpty.data, diagnostics };
    }

    if (configuredError) diagnostics.push(configuredError.message);

    if (semanticMatches.length > 0) {
      diagnostics.push(
        `Assets schema discovery matched ${semanticMatches
          .slice(0, this.mapping.discovery.maxCandidates)
          .map(schema => `"${schemaDisplayName(schema)}"`)
          .join(', ')} but returned no objects.`
      );
    } else {
      // Keep the list of accessible schema names short and safe for display.
      diagnostics.push(
        `No Assets object schema matched the configured selectors. Available schemas: ${availableSchemaNames(schemas)}. ` +
        this.configuredSelectorHint(selectors)
      );
    }

    return { workspaceId, data: emptyData(), diagnostics };

  }

}
