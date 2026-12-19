import {
  ASSETS_ENV_KEYS,
  SERVICE_REFERENCE_PREFIX,
  matchesConfiguredNames,
  resolveAssetsMapping
} from '../config/assets.config.js';


function formatNameList(values, limit = 8) {
  const cleaned = Array.from(values || [])
    .map(value => String(value ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, limit)
    .map(value => `"${value.slice(0, 80)}"`);

  return cleaned.length ? cleaned.join(', ') : 'none';
}


export class ServiceDependencyService {

  constructor({ assetsAdapter, mapping = {}, env = process.env } = {}) {

    this.assetsAdapter = assetsAdapter;

    // If the adapter resolved its own mapping (constructor option or Forge
    // environment variables), reuse it so discovery and mapping always agree.
    // An explicit service mapping overrides it; otherwise defaults/env apply.
    const adapterMapping = assetsAdapter?.mapping;

    if (mapping && typeof mapping === 'object' && Object.keys(mapping).length > 0) {
      this.mapping = resolveAssetsMapping({
        ...(adapterMapping || {}),
        ...mapping,
        discovery: {
          ...(adapterMapping?.discovery || {}),
          ...(mapping.discovery && typeof mapping.discovery === 'object' ? mapping.discovery : {})
        }
      }, { env });
    } else {
      this.mapping = adapterMapping || resolveAssetsMapping({}, { env });
    }

  }


  async discover(knownServices = []) {

    // Dependencies are only kept between discovered services, so with no
    // services there is nothing to map. Skip the Assets workspace and
    // object queries instead of spending two calls and reporting a
    // misleading "partial" status.
    if (knownServices.length === 0) {
      return {
        source: 'assets',

        status: 'not-collected',

        reason: 'No affected services were discovered.',

        relationships: [],

        warnings: [],

        statistics: {
          registryObjects: 0,
          mappedObjects: 0,
          matchedServices: 0,
          unmatchedServices: 0,
          dependencies: 0
        },

        collectedAt: new Date().toISOString()
      };
    }

    const rawResults =
      await this.assetsAdapter.discoverSoftwareRegistry();

    const results = Array.isArray(rawResults) ? rawResults : [];

    const knownServiceIds = new Set(
      knownServices.map(service => service.id)
    );

    const objects = new Map();
    const dependencies = new Map();
    const warnings = [];

    if (!Array.isArray(rawResults)) {
      warnings.push('Assets discovery returned a malformed result list.');
    }

    let registryObjects = 0;

    let matchedServiceAttribute = false;
    let malformedObjectSeen = false;

    const availableAttributes = new Set();
    const availableReferenceTypes = new Set();

    // Phase 1: Normalize Assets objects.

    for (const result of results) {

      if (!result || typeof result !== 'object') {
        warnings.push('Assets discovery contained a malformed result entry.');
        continue;
      }

      // The adapter reports schema discovery and mapping issues as
      // diagnostics. They become normal warnings on the module result.
      const resultDiagnostics = Array.isArray(result.diagnostics)
        ? result.diagnostics
        : Array.isArray(result.warnings)
          ? result.warnings
          : [];

      for (const diagnostic of resultDiagnostics) {
        if (typeof diagnostic === 'string' && diagnostic.trim()) {
          warnings.push(diagnostic);
        }
      }

      const workspaceId = result.workspaceId;
      const data = result.data;

      if (!data || typeof data !== 'object') {
        warnings.push(
          `Assets response for workspace ${workspaceId || 'unknown'} was malformed.`
        );
        continue;
      }

      const rawDefinitions = data.objectTypeAttributes;

      if (rawDefinitions !== undefined && !Array.isArray(rawDefinitions)) {
        warnings.push(
          `Assets attribute definitions for workspace ${workspaceId || 'unknown'} were malformed.`
        );
      }

      const definitions = new Map();

      for (const definition of Array.isArray(rawDefinitions) ? rawDefinitions : []) {

        if (!definition || typeof definition !== 'object') continue;

        if (definition.id !== undefined && definition.id !== null) {
          definitions.set(String(definition.id), definition);
        }

        if (definition.name) {
          availableAttributes.add(String(definition.name));
        }

        if (definition.referenceType?.name) {
          availableReferenceTypes.add(String(definition.referenceType.name));
        }

      }

      const rawEntries =
        data.values !== undefined
          ? data.values
          : data.objectEntries;

      if (rawEntries !== undefined && !Array.isArray(rawEntries)) {
        warnings.push(
          `Assets objects for workspace ${workspaceId || 'unknown'} were malformed.`
        );
      }

      const entries = Array.isArray(rawEntries) ? rawEntries : [];

      registryObjects += entries.length;

      if (
        data.isLast === false ||
        data.isLastPage === false ||
        data.hasMoreResults === true
      ) {
        warnings.push(
          'Software Registry results are incomplete'
        );
      }

      for (const object of entries) {

        if (!object || typeof object !== 'object') {
          malformedObjectSeen = true;
          continue;
        }

        const rawAttributes = object.attributes;

        if (rawAttributes !== undefined && !Array.isArray(rawAttributes)) {
          malformedObjectSeen = true;
        }

        const attributes = (Array.isArray(rawAttributes) ? rawAttributes : [])
          .filter(attribute => attribute && typeof attribute === 'object')
          .map(attribute => {

            const definition = definitions.get(
              String(attribute.objectTypeAttributeId)
            );

            if (definition?.name) {
              availableAttributes.add(String(definition.name));
            }

            if (definition?.referenceType?.name) {
              availableReferenceTypes.add(String(definition.referenceType.name));
            }

            return {
              definition,
              values: Array.isArray(attribute.objectAttributeValues)
                ? attribute.objectAttributeValues.filter(value => value && typeof value === 'object')
                : []
            };

          });

        const serviceIdAttribute = attributes.find(
          attribute =>
            matchesConfiguredNames(
              attribute.definition?.name,
              this.mapping.serviceIdAttributeNames
            )
        );

        if (serviceIdAttribute) matchedServiceAttribute = true;

        const serviceId =
          serviceIdAttribute?.values?.[0]?.value;

        if (
          typeof serviceId !== 'string' ||
          !serviceId.startsWith(SERVICE_REFERENCE_PREFIX)
        ) {
          continue;
        }

        const globalId =
          object.globalId ||
          `${workspaceId}:${object.id}`;

        objects.set(globalId, {
          globalId,
          workspaceId,
          objectId: String(object.id),
          objectKey: object.objectKey,
          serviceId,
          name: object.label,
          attributes
        });
      }
    }

    if (malformedObjectSeen) {
      warnings.push(
        'One or more Assets objects had malformed attributes and were skipped.'
      );
    }

    // If objects were returned but none matched the configured service ID
    // attribute (or the attribute did not contain a service ARI), explain
    // exactly which names ChangeLens looked for instead of silently
    // returning an empty dependency set.
    if (registryObjects > 0 && objects.size === 0) {
      if (!matchedServiceAttribute) {
        warnings.push(
          `No Assets attribute matched the configured service ID attribute name(s) ` +
          `(${this.mapping.serviceIdAttributeNames.join(', ') || 'none'}). ` +
          `Available attributes: ${formatNameList(availableAttributes)}. ` +
          `Configure ${ASSETS_ENV_KEYS.serviceIdAttributes} if this site uses a different name.`
        );
      } else {
        warnings.push(
          `Assets objects did not contain a valid Jira Service Management service reference ` +
          `(${SERVICE_REFERENCE_PREFIX}). Check the configured service ID attribute mapping.`
        );
      }
    }

    // Phase 2: Extract explicit dependencies.

    let matchedDependencyReference = false;

    for (const object of objects.values()) {

      if (!knownServiceIds.has(object.serviceId)) {
        continue;
      }

      for (const attribute of object.attributes) {

        const definition = attribute.definition;

        const referenceTypeName = definition?.referenceType?.name;

        if (referenceTypeName) {
          availableReferenceTypes.add(String(referenceTypeName));
        }

        if (
          !matchesConfiguredNames(
            referenceTypeName,
            this.mapping.dependencyReferenceTypeNames
          )
        ) {
          continue;
        }

        matchedDependencyReference = true;

        for (const value of attribute.values) {

          const reference = value.referencedObject;

          if (!reference) {
            continue;
          }

          const targetGlobalId =
            reference.globalId ||
            `${object.workspaceId}:${reference.id}`;

          const target = objects.get(targetGlobalId);

          if (!target) {
            warnings.push(
              `Unresolved Assets reference: ${
                targetGlobalId
              }`
            );

            continue;
          }

          if (!knownServiceIds.has(target.serviceId)) {
            warnings.push(
              `Dependency outside discovered services: ${
                target.objectKey
              }`
            );

            continue;
          }

          if (object.serviceId === target.serviceId) {
            continue;
          }

          const id = JSON.stringify([
            object.serviceId,
            target.serviceId,
            'DEPENDS_ON'
          ]);

          dependencies.set(id, {
            id,

            sourceServiceId: object.serviceId,

            targetServiceId: target.serviceId,

            sourceName: object.name,

            targetName: target.name,

            type: 'DEPENDS_ON',

            direction: 'outbound',

            evidence: {
              source: 'assets',

              workspaceId: object.workspaceId,

              sourceObjectKey: object.objectKey,

              targetObjectKey: target.objectKey,

              attributeName: definition.name,

              attributeId: String(definition.id),

              referenceTypeId:
                definition.referenceType.id,

              referenceType:
                definition.referenceType.name
            }
          });
        }
      }
    }

    if (objects.size > 0 && !matchedDependencyReference) {
      if (availableReferenceTypes.size > 0) {
        warnings.push(
          `No Assets reference attribute matched the configured dependency reference type name(s) ` +
          `(${this.mapping.dependencyReferenceTypeNames.join(', ') || 'none'}). ` +
          `Available reference types: ${formatNameList(availableReferenceTypes)}. ` +
          `Configure ${ASSETS_ENV_KEYS.dependencyReferenceTypes} if this site uses a different name.`
        );
      } else {
        warnings.push(
          `Mapped Assets objects contain no dependency reference attributes. ` +
          `Configure ${ASSETS_ENV_KEYS.dependencyReferenceTypes} if dependencies are modelled in another schema.`
        );
      }
    }

    const relationships =
      Array.from(dependencies.values());

    const matchedServices = new Set(
      Array.from(objects.values())
        .filter(object =>
          knownServiceIds.has(object.serviceId)
        )
        .map(object => object.serviceId)
    );

    const unmatchedServices = knownServices.filter(
      service => !matchedServices.has(service.id)
    );

    if (unmatchedServices.length > 0) {
      warnings.push(
        `${unmatchedServices.length} services could not be matched to Assets`
      );
    }

    if (results.length === 0) {
      warnings.push(
        'No accessible Assets workspaces'
      );
    }

    return {
      source: 'assets',

      status:
        warnings.length > 0
          ? 'partial'
          : 'collected',

      relationships,

      warnings: [...new Set(warnings)],

      statistics: {
        registryObjects,

        mappedObjects: objects.size,

        matchedServices: matchedServices.size,

        unmatchedServices:
          unmatchedServices.length,

        dependencies: relationships.length
      },

      collectedAt: new Date().toISOString()
    };
  }
}
