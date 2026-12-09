import api, { route } from '@forge/api';

export class JsmRequestAdapter {

  async fetchRequest(issueKey) {

    const response = await api
      .asUser()
      .requestJira(
        route`/rest/servicedeskapi/request/${issueKey}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `Request retrieval failed: HTTP ${response.status}`
      );
    }

    return response.json();
  }


  async fetchStatusHistory(issueKey) {

    const response = await api
      .asUser()
      .requestJira(
        route`/rest/servicedeskapi/request/${issueKey}/status?start=0&limit=50`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `Status history failed: HTTP ${response.status}`
      );
    }

    return response.json();
  }


  async fetchSla(issueKey) {

    const response = await api
      .asUser()
      .requestJira(
        route`/rest/servicedeskapi/request/${issueKey}/sla?start=0&limit=50`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json'
          }
        }
      );

    if (!response.ok) {
      throw new Error(
        `SLA retrieval failed: HTTP ${response.status}`
      );
    }

    return response.json();
  }


  async collect(issueKey) {

    const operations = [
      ['request', this.fetchRequest(issueKey)],

      ['statusHistory',
        this.fetchStatusHistory(issueKey)],

      ['sla', this.fetchSla(issueKey)]
    ];

    const results = await Promise.allSettled(
      operations.map(operation => operation[1])
    );

    const context = {
      issueKey,

      source: 'jiraServiceManagement',

      status: 'collected',

      request: null,

      statusHistory: null,

      sla: null,

      warnings: []
    };

    results.forEach((result, index) => {

      const name = operations[index][0];

      if (result.status === 'fulfilled') {

        context[name] = result.value;

      } else {

        context.warnings.push({
          operation: name,
          message: result.reason.message
        });

      }
    });

    if (context.warnings.length === operations.length) {
      context.status = 'failed';

    } else if (context.warnings.length > 0) {
      context.status = 'partial';
    }

    return context;
  }
}