import api, { route } from '@forge/api';

export class AssetsAdapter {

  async getWorkspaces() {

    const response = await api
      .asUser()
      .requestJira(
        route`/rest/servicedeskapi/assets/workspace`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `Workspace discovery failed: HTTP ${response.status}`
      );
    }

    const data = await response.json();

    return data.values || [];
  }


  async queryObjects(workspaceId, query) {

    const response = await api
      .asUser()
      .requestJira(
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
        }
      );

    if (!response.ok) {

      const body = await response.text();

      throw new Error(
        `Assets query failed: HTTP ${response.status}: ${
          body.slice(0, 500)
        }`
      );
    }

    return await response.json();
  }


  async discoverSoftwareRegistry() {

    const workspaces = await this.getWorkspaces();

    const results = [];

    for (const workspace of workspaces) {

const data = await this.queryObjects(
  workspace.workspaceId,
  'objectSchema = "a_software_registry"'
);

      results.push({
        workspaceId: workspace.workspaceId,
        data
      });
    }

    return results;
  }
}