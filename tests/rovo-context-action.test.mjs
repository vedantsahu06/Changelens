import test from 'node:test';

import assert from 'node:assert/strict';

import {
  createContextAction
} from '../src/rovo/services/context-action.service.js';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';

import {
  RovoEvidenceSerializer
} from '../src/rovo/services/evidence-serializer.service.js';


const CLOUD_ID =
  '0d031f6d-e7f5-4f91-bcbc-3c1b6c0c33bf';


const INVOCATION_CONTEXT = {

  principal: {
    accountId: 'test-account'
  },

  installation: {

    contexts: [
      {
        cloudId: CLOUD_ID
      }
    ]

  }

};


function createPayload() {

  return {

    issueKey: 'CL-1',

    context: {

      cloudId: CLOUD_ID

    }

  };

}


function createSnapshot() {

  return {

    context: {

      jira: {

        issue: {

          id: '10001',

          key: 'CL-1',

          summary: 'Modify payment retries',

          description:
            'Implement controlled network retries.',

          status: 'To Do'

        },

        relationships: {
          linkedIssues: []
        }

      }

    },

    validation: {

      status: 'valid-with-limitations',

      graphIntegrity: 'passed',

      warnings: []

    },

    sources: {

      jira: {
        status: 'collected'
      }

    },

    warnings: []

  };

}


function createHarness(overrides = {}) {

  const calls = {

    authorization: 0,

    discovery: 0,

    serialization: 0

  };


  const realAuthorization =
    new RovoAuthorizationService({

      requestJira: async () => ({

        status: 200,

        ok: true,

        json: async () => ({
          id: '10001',
          key: 'CL-1'
        })

      })

    });


  const realSerializer =
    new RovoEvidenceSerializer();


  const authorizationService = {

    normalizeIssueKey: value =>
      realAuthorization.normalizeIssueKey(value),

    authorizeIssue: async (key, context) => {

      calls.authorization++;

      if (overrides.authorizeIssue) {

        return overrides.authorizeIssue(
          key,
          context
        );

      }

      return realAuthorization.authorizeIssue(
        key,
        context
      );

    }

  };


  const contextDiscoveryService = {

    discover: async (key, cloudId) => {

      calls.discovery++;

      if (overrides.discover) {

        return overrides.discover(
          key,
          cloudId
        );

      }

      return createSnapshot();

    }

  };


  const evidenceSerializer = {

    serialize: (snapshot, options) => {

      calls.serialization++;

      if (overrides.serialize) {

        return overrides.serialize(snapshot);

      }

      return realSerializer.serialize(snapshot, options);

    }

  };


  const action = createContextAction({

    authorizationService,

    contextDiscoveryService,

    evidenceSerializer,

    maxResponseBytes:
      overrides.maxResponseBytes,

    logger: {
      log() {},
      error() {}
    }

  });


  return {
    action,
    calls
  };

}


// 1. Successful action execution

test('Executes authorized context discovery', async () => {

  const { action, calls } = createHarness();

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.module, 'M0');

  assert.equal(result.issueKey, 'CL-1');

  assert.equal(
    result.evidence.issue.key,
    'CL-1'
  );

  assert.deepEqual(calls, {
    authorization: 1,
    discovery: 1,
    serialization: 1
  });

});


// 2. Invalid issue input

test('Rejects invalid issue keys before discovery', async () => {

  const { action, calls } = createHarness();

  const result = await action({

    issueKey: '../CL-1',

    context: {
      cloudId: CLOUD_ID
    }

  }, INVOCATION_CONTEXT);

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'INVALID_ISSUE_KEY'
  );

  assert.equal(calls.authorization, 0);

  assert.equal(calls.discovery, 0);

});


// 3. Missing identity

test('Rejects unauthenticated execution', async () => {

  const { action, calls } = createHarness();

  const result = await action(
    createPayload(),
    {}
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'AUTHENTICATION_REQUIRED'
  );

  assert.equal(calls.discovery, 0);

});


// 4. Unauthorized issue

test('Does not discover inaccessible issues', async () => {

  const { action, calls } = createHarness({

    authorizeIssue: async () => ({

      authorized: false,

      code: 'ISSUE_ACCESS_UNAVAILABLE',

      message: 'Issue unavailable.'

    })

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'ISSUE_ACCESS_UNAVAILABLE'
  );

  assert.equal(calls.discovery, 0);

  assert.equal(calls.serialization, 0);

});


// 5. Model-supplied identity

test('Does not trust identity supplied in action inputs', async () => {

  const { action, calls } = createHarness();

  const result = await action({

    ...createPayload(),

    accountId: 'privileged-account',

    principal: {
      accountId: 'privileged-account'
    }

  }, {});

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'AUTHENTICATION_REQUIRED'
  );

  assert.equal(calls.discovery, 0);

});


// 6. Missing cloud context

test('Rejects missing cloud context', async () => {

  const { action, calls } = createHarness();

  const result = await action({

    issueKey: 'CL-1'

  }, INVOCATION_CONTEXT);

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CLOUD_CONTEXT_UNAVAILABLE'
  );

  assert.equal(calls.discovery, 0);

});


// 7. Malformed cloud context

test('Rejects malformed cloud identifiers', async () => {

  const { action, calls } = createHarness();

  const payload = createPayload();

  payload.context.cloudId =
    'invalid-cloud-id';

  const result = await action(
    payload,
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CLOUD_CONTEXT_UNAVAILABLE'
  );

  assert.equal(calls.discovery, 0);

});


// 8. Cloud mismatch

test('Rejects installation cloud mismatch', async () => {

  const { action, calls } = createHarness();

  const payload = createPayload();

  payload.context.cloudId =
    '11111111-2222-3333-4444-555555555555';

  const result = await action(
    payload,
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CLOUD_CONTEXT_MISMATCH'
  );

  assert.equal(calls.discovery, 0);

});


// 9. Incorrect root issue

test('Rejects mismatched discovered issue identity', async () => {

  const { action, calls } = createHarness({

    discover: async () => {

      const snapshot = createSnapshot();

      snapshot.context.jira.issue.id = '99999';

      return snapshot;

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_IDENTITY_MISMATCH'
  );

  assert.equal(calls.serialization, 0);

});


// 10. Invalid snapshot

test('Rejects invalid engineering snapshots', async () => {

  const { action, calls } = createHarness({

    discover: async () => {

      const snapshot = createSnapshot();

      snapshot.validation.status = 'invalid';

      return snapshot;

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_VALIDATION_FAILED'
  );

  assert.equal(calls.serialization, 0);

});


// 11. Failed graph validation

test('Rejects snapshots with graph integrity failures', async () => {

  const { action, calls } = createHarness({

    discover: async () => {

      const snapshot = createSnapshot();

      snapshot.validation.graphIntegrity =
        'failed';

      return snapshot;

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_VALIDATION_FAILED'
  );

  assert.equal(calls.serialization, 0);

});


// 12. Missing validation

test('Rejects unvalidated snapshots', async () => {

  const { action } = createHarness({

    discover: async () => {

      const snapshot = createSnapshot();

      delete snapshot.validation;

      return snapshot;

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_VALIDATION_FAILED'
  );

});


// 13. Valid with limitations

test('Accepts valid snapshots with source limitations', async () => {

  const { action } = createHarness();

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(
    result.status,
    'valid-with-limitations'
  );

});


// 14. Oversized response

test('Rejects responses exceeding the byte limit', async () => {

  const { action } = createHarness({

    maxResponseBytes: 1024,

    serialize: () => ({
      content: 'A'.repeat(5000)
    })

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'RESPONSE_SIZE_LIMIT'
  );

  assert.equal(result.evidence, undefined);

});


// 15. Discovery exception

test('Handles discovery failures safely', async () => {

  const { action } = createHarness({

    discover: async () => {

      throw new Error(
        'Sensitive backend information'
      );

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_DISCOVERY_FAILED'
  );

  assert.equal(

    JSON.stringify(result).includes(
      'Sensitive backend information'
    ),

    false

  );

});


// 16. Serializer exception

test('Handles serialization failures safely', async () => {

  const { action } = createHarness({

    serialize: () => {

      throw new Error(
        'Serialization failed'
      );

    }

  });

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, false);

  assert.equal(
    result.error.code,
    'CONTEXT_DISCOVERY_FAILED'
  );

});


// 17. Execution metadata

test('Reports fresh non-persisted context execution', async () => {

  const { action } = createHarness();

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(
    result.execution.contextMode,
    'fresh-discovery'
  );

  assert.equal(
    result.execution.persisted,
    false
  );

  assert.ok(
    result.execution.durationMs >= 0
  );

});


// 18. Jira context fallback

test('Supports platform-provided Jira issue context', async () => {

  const { action } = createHarness();

  const result = await action({

    context: {

      cloudId: CLOUD_ID,

      jira: {
        issueKey: 'CL-1'
      }

    }

  }, INVOCATION_CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.issueKey, 'CL-1');

});

// 19. Blast Radius and persistence

test('Embeds the Blast Radius headline in the context result', async () => {

  const { action } = createHarness();

  const result = await action(
    createPayload(),
    INVOCATION_CONTEXT
  );

  assert.equal(result.success, true);

  assert.equal(result.evidence.blastRadius.module, 'M1');

  assert.equal(result.evidence.blastRadius.available, true);

  assert.match(
    result.evidence.analyticalCapabilities.blastRadius,
    /Included/
  );

});


test('Still returns context when Blast Radius throws', async () => {

  const action = createContextAction({

    authorizationService: {
      normalizeIssueKey: value =>
        new RovoAuthorizationService().normalizeIssueKey(value),
      authorizeIssue: async () => ({
        authorized: true,
        accountId: 'test-account',
        issueKey: 'CL-1',
        issueId: '10001'
      })
    },

    contextDiscoveryService: {
      discover: async () => createSnapshot()
    },

    evidenceSerializer: new RovoEvidenceSerializer(),

    analyzeBlastRadius: () => {
      throw new Error('boom');
    },

    logger: { log() {}, error() {} }

  });

  const result = await action(createPayload(), INVOCATION_CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.evidence.blastRadius.available, false);

});


test('Reuses a recent panel-collected snapshot without calling discovery again', async () => {

  const snapshot = createSnapshot();
  snapshot.context.codeContext = {
    provider: 'bitbucket',
    status: 'collected',
    repositories: [{ id: 'repo-1', workspace: 'one-atlas-zzqz', repositorySlug: 'buckettest', fullName: 'one-atlas-zzqz/buckettest' }],
    pullRequests: [],
    commits: [],
    changedFiles: [],
    sourceFiles: [],
    symbols: [],
    changedSymbols: [],
    dependencies: [],
    findings: [],
    historicalChanges: [],
    coverage: {},
    warnings: []
  };
  snapshot.sources.bitbucket = { status: 'collected', provider: 'bitbucket' };

  let discoveryCalls = 0;
  const action = createContextAction({
    authorizationService: {
      normalizeIssueKey: value =>
        new RovoAuthorizationService().normalizeIssueKey(value),
      authorizeIssue: async () => ({
        authorized: true,
        accountId: 'test-account',
        issueKey: 'CL-1',
        issueId: '10001'
      })
    },
    contextDiscoveryService: {
      async discover() {
        discoveryCalls += 1;
        return snapshot;
      }
    },
    evidenceSerializer: new RovoEvidenceSerializer(),
    snapshotRepository: {
      async getLatest(accountId, issueKey) {
        assert.equal(accountId, 'test-account');
        assert.equal(issueKey, 'CL-1');
        return {
          snapshot: structuredClone(snapshot),
          snapshotId: 'snap-panel',
          createdAt: new Date().toISOString()
        };
      }
    },
    bitbucketAuthService: {
      async getConnectionStatus() {
        // Simulates Forge Rovo action not seeing the resolver's grant.
        return { connected: false, reason: 'AUTHORIZATION_REQUIRED' };
      }
    },
    logger: { log() {}, error() {}, warn() {} }
  });

  const result = await action(createPayload(), INVOCATION_CONTEXT);

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(discoveryCalls, 0);
  assert.ok(result.evidence.codeIntelligence);
  assert.equal(result.evidence.codeIntelligence.status, 'collected');
  assert.equal(result.evidence.codeIntelligence.repositories.length, 1);
  assert.equal(result.execution.contextMode, 'reused-recent-snapshot');
  assert.doesNotMatch(JSON.stringify(result), /snap-panel/);
});


test('Persists the snapshot for reuse by the analysis actions', async () => {

  const saved = [];

  const action = createContextAction({

    authorizationService: {
      normalizeIssueKey: value =>
        new RovoAuthorizationService().normalizeIssueKey(value),
      authorizeIssue: async () => ({
        authorized: true,
        accountId: 'test-account',
        issueKey: 'CL-1',
        issueId: '10001'
      })
    },

    contextDiscoveryService: {
      discover: async () => createSnapshot()
    },

    evidenceSerializer: new RovoEvidenceSerializer(),

    snapshotRepository: {
      async save(snapshot, accountId) {
        saved.push([snapshot.context.jira.issue.key, accountId]);
        return { snapshotId: 'snap-1', createdAt: new Date().toISOString() };
      }
    },

    logger: { log() {}, error() {} }

  });

  const result = await action(createPayload(), INVOCATION_CONTEXT);

  assert.equal(result.success, true);

  assert.equal(result.execution.persisted, true);

  assert.deepEqual(saved, [['CL-1', 'test-account']]);

  // The internal snapshot identifier is never exposed to Rovo.
  assert.doesNotMatch(JSON.stringify(result), /snap-1/);

});
