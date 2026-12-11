export class ServiceDependencyService {

  constructor({ assetsAdapter }) {
    this.assetsAdapter = assetsAdapter;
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

    const results =
      await this.assetsAdapter.discoverSoftwareRegistry();

    const knownServiceIds = new Set(
      knownServices.map(service => service.id)
    );

    const objects = new Map();
    const dependencies = new Map();
    const warnings = [];

    let registryObjects = 0;

    // Phase 1: Normalize Assets objects.

    for (const result of results) {

      const workspaceId = result.workspaceId;
      const data = result.data;

      const definitions = new Map(
        (data.objectTypeAttributes || []).map(
          definition => [
            String(definition.id),
            definition
          ]
        )
      );

      const entries =
        data.values ||
        data.objectEntries ||
        [];

      registryObjects += entries.length;

      if (
        data.isLast === false ||
        data.hasMoreResults === true
      ) {
        warnings.push(
          'Software Registry results are incomplete'
        );
      }

      for (const object of entries) {

        const attributes = (object.attributes || [])
          .map(attribute => ({
            definition: definitions.get(
              String(attribute.objectTypeAttributeId)
            ),
            values:
              attribute.objectAttributeValues || []
          }));

        const serviceIdAttribute = attributes.find(
          attribute =>
            attribute.definition?.name ===
            'a_service_id'
        );

        const serviceId =
          serviceIdAttribute?.values?.[0]?.value;

        if (
          typeof serviceId !== 'string' ||
          !serviceId.startsWith(
            'ari:cloud:graph::service/'
          )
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

    // Phase 2: Extract explicit dependencies.

    for (const object of objects.values()) {

      if (!knownServiceIds.has(object.serviceId)) {
        continue;
      }

      for (const attribute of object.attributes) {

        const definition = attribute.definition;

        if (
          definition?.referenceType?.name !==
          'a_depends_on'
        ) {
          continue;
        }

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