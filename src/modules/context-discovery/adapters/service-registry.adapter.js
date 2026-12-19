import { assumeTrustedRoute } from '@forge/api';
import { jiraRequest } from '../../../shared/utils/forge-request.js';

const SERVICE_ARI_PATTERN =
  /^ari:cloud:graph::service\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;

export class ServiceRegistryAdapter {

  async fetchService(serviceId) {
    try {
      // Validate the service identifier before constructing the route.
      if (
        typeof serviceId !== 'string' ||
        !SERVICE_ARI_PATTERN.test(serviceId)
      ) {
        throw new Error('Invalid service ARI');
      }

      const encodedId = encodeURIComponent(serviceId);

      const path =
        `/jsm/api/v1/services/${encodedId}`;

      const response = await jiraRequest({
        path: assumeTrustedRoute(path),
        options: {
          method: 'GET',

          headers: {
            Accept: 'application/json'
          }
        }
      });

      if (!response.ok) {
        const body = await response.text();

        return {
          id: serviceId,

          metadataStatus: 'unavailable',

          error: `HTTP ${response.status}`,

          responseBody: body.slice(0, 500)
        };
      }

      const data = await response.json();

      if (!data.name) {
        return {
          id: serviceId,

          metadataStatus: 'unavailable',

          error: 'Service name missing from response'
        };
      }

      return {
        id: serviceId,

        name: data.name,

        description: data.description ?? null,

        tier: data.tier ?? null,

        serviceType: data.type ?? null,

        owner: data.owner ?? null,

        changeApprovers:
          data.changeApprovers ?? null,

        responders:
          data.responders ?? null,

        stakeholders:
          data.stakeholders ?? null,

        projects:
          data.projects ?? null,

        metadataStatus: 'collected',

        retrievedAt: new Date().toISOString()
      };

    } catch (error) {
      return {
        id: serviceId,

        metadataStatus: 'failed',

        error: error.message
      };
    }
  }
}