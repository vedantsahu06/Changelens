import test from 'node:test';
import assert from 'node:assert/strict';

import {
  serializeCodeIntelligenceForRovo
} from '../src/rovo/services/code-intelligence-serializer.service.js';
import {
  RovoEvidenceSerializer
} from '../src/rovo/services/evidence-serializer.service.js';
import {
  createCodeIntelligenceAction
} from '../src/rovo/services/code-intelligence-action.service.js';
import {
  createContextAction
} from '../src/rovo/services/context-action.service.js';
import {
  resolveAnalysisSnapshot
} from '../src/rovo/services/rovo-snapshot.service.js';
import {
  resolveRovoIdentity,
  installationIdFromContext,
  handlerContextForRovo
} from '../src/modules/code-intelligence/utils/identity.js';
import {
  setSnapshotCodeAccessChecker
} from '../src/shared/utils/snapshot-code-access.js';
import {
  buildSnapshotWithCode,
  buildCodeContext
} from './fixtures/code-intelligence.fixture.mjs';


const CLOUD_ID = '4a175c33-1fd8-4df6-89fd-af3ec882d4ad';
const NOW = () => new Date().toISOString();

function authorizationService(issueId = 'id-CL-1') {
  return {
    normalizeIssueKey(value) {
      const key = String(value || '').trim().toUpperCase();
      return /^[A-Z][A-Z0-9_]+-[1-9]\d*$/.test(key) ? key : null;
    },
    async authorizeIssue(issueKey, context) {
      const accountId = context?.principal?.accountId;
      if (!accountId) {
        return { authorized: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.' };
      }
      return {
        authorized: true,
        accountId,
        issueKey,
        issueId
      };
    }
  };
}

function payload() {
  return { issueKey: 'CL-1', context: { cloudId: CLOUD_ID } };
}

function invocationContext(accountId = 'viewer') {
  return {
    principal: { accountId },
    installation: { contexts: [{ cloudId: CLOUD_ID }] }
  };
}


test('Rovo code serializer is bounded, redacted and never includes raw source or diff lines', () => {
  const codeContext = buildCodeContext();
  const result = serializeCodeIntelligenceForRovo(codeContext);

  assert.equal(result.provider, 'bitbucket');
  assert.equal(result.readOnly, true);
  assert.equal(result.summary.changedFiles, 1);
  assert.equal(result.changedFiles[0].path, 'src/auth.js');
  assert.equal(result.changedSymbols[0].name, 'loginHandler');
  assert.equal(result.findings.length, 2);
  assert.equal(result.findings[0].confidence.includes('confidence'), true);
  assert.ok(result.interpretation.some(line => /never modifies Bitbucket/.test(line)));

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('const secret'), false);
  assert.equal(serialized.includes('return helper(password)'), false);
  assert.equal(serialized.includes('supersecret123'), false);
  assert.equal(serialized.includes('"hunks"'), false);

  const huge = buildCodeContext({
    repositories: Array.from({ length: 20 }, (_, index) => ({
      ...buildCodeContext().repositories[0],
      id: `repo-${index}`,
      fullName: `pay/repo-${index}`
    })),
    pullRequests: Array.from({ length: 20 }, (_, index) => ({
      ...buildCodeContext().pullRequests[0],
      id: `pr-${index}`,
      pullRequestId: index + 1
    })),
    changedFiles: Array.from({ length: 100 }, (_, index) => ({
      ...buildCodeContext().changedFiles[0],
      id: `file-${index}`,
      path: `src/file-${index}.js`
    })),
    findings: Array.from({ length: 100 }, (_, index) => ({
      ...buildCodeContext().findings[0],
      id: `finding-${index}`,
      description: index === 0 ? 'password = "supersecret123"' : 'Authentication flow changed.'
    })),
    warnings: Array.from({ length: 100 }, (_, index) => ({
      code: `CODE_${index}`,
      message: `Warning ${index}`
    }))
  });
  const bounded = serializeCodeIntelligenceForRovo(huge);
  assert.equal(bounded.repositories.length, 5);
  assert.equal(bounded.pullRequests.length, 5);
  assert.equal(bounded.changedFiles.length, 30);
  assert.equal(bounded.findings.length, 20);
  assert.equal(bounded.warnings.length, 15);
  assert.ok(JSON.stringify(bounded).includes('[REDACTED]'));
});


test('M0 Rovo evidence embeds codeIntelligence and never embeds raw source', () => {
  const serializer = new RovoEvidenceSerializer();
  const snapshot = buildSnapshotWithCode();
  snapshot.context.codeContext.findings[0].description = 'Bearer abcdefghijklmnopqrstuvwxyz123456 leaked';
  const result = serializer.serialize(snapshot);

  assert.equal(result.codeIntelligence.provider, 'bitbucket');
  assert.equal(result.codeIntelligence.readOnly, true);
  assert.equal(JSON.stringify(result).includes('abcdefghijklmnopqrstuvwxyz123456'), false);
  assert.equal(JSON.stringify(result).includes('supersecret123'), false);
  assert.ok(result.analyticalCapabilities.codeIntelligence.includes('analyze-code-intelligence'));

  const withoutCode = serializer.serialize({
    ...snapshot,
    context: { ...snapshot.context, codeContext: null },
    sources: { ...snapshot.sources, bitbucket: { status: 'not_integrated' } }
  });
  assert.equal(withoutCode.codeIntelligence, null);
});


test('Rovo code action returns authorized code context and revalidates disconnected connections', async () => {
  const snapshot = buildSnapshotWithCode();
  let connection = { connected: true };
  const repository = {
    async getLatest() {
      return {
        snapshot,
        snapshotId: 'snap-1',
        createdAt: NOW()
      };
    }
  };
  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: repository,
    contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
    repositoryAssociationRepository: { async list() { return []; } },
    bitbucketAuthService: {
      async getConnectionStatus() { return connection; }
    },
    logger: { error() {}, log() {} }
  });

  const connected = await action(payload(), invocationContext());
  assert.equal(connected.success, true);
  assert.equal(connected.module, 'M0');
  assert.equal(connected.status, 'collected');
  assert.equal(connected.codeIntelligence.summary.findings, 2);
  assert.equal(connected.codeIntelligence.findings[0].title, 'Authentication or authorization code changed');
  assert.equal(JSON.stringify(connected).includes('const secret'), false);
  assert.equal(JSON.stringify(connected).includes('supersecret123'), false);

  connection = { connected: false, reason: 'DISCONNECTED' };
  const disconnected = await action(payload(), invocationContext());
  assert.equal(disconnected.success, true);
  assert.equal(disconnected.codeIntelligence.status, 'unavailable');
  assert.match(disconnected.codeIntelligence.explanation, /disconnected/i);
  assert.equal(disconnected.codeIntelligence.findings.length, 0);
});


test('Rovo code action discovers with trusted identity and user associations when no snapshot exists', async () => {
  const calls = [];
  const snapshot = buildSnapshotWithCode();
  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: {
      async getLatest() { return null; },
      async save() { return { snapshotId: 'snap-fresh', createdAt: NOW() }; }
    },
    contextDiscoveryService: {
      async discover(issueKey, cloudId, options) {
        calls.push({ issueKey, cloudId, options });
        return snapshot;
      }
    },
    repositoryAssociationRepository: {
      async list(issueKey) {
        calls.push({ listFor: issueKey });
        return [{ issueKey, workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }];
      }
    },
    bitbucketAuthService: { async getConnectionStatus() { return { connected: true }; } },
    maxResponseBytes: 5,
    logger: { error() {}, log() {} }
  });

  const tooSmall = await action(payload(), invocationContext('account-1'));
  assert.equal(tooSmall.success, false);
  assert.equal(tooSmall.error.code, 'RESPONSE_SIZE_LIMIT');

  assert.equal(calls[0].listFor, 'CL-1');
  assert.equal(calls[1].issueKey, 'CL-1');
  assert.equal(calls[1].cloudId, CLOUD_ID);
  assert.equal(calls[1].options.identity.accountId, 'account-1');
  assert.equal(calls[1].options.identity.cloudId, CLOUD_ID);
  assert.equal(calls[1].options.userAssociations.length, 1);

  const unauthorized = await action(payload(), {});
  assert.equal(unauthorized.success, false);
  assert.equal(unauthorized.error.code, 'AUTHENTICATION_REQUIRED');
});


test('Rovo context action passes trusted identity and tenant-scoped user associations', async () => {
  const snapshot = buildSnapshotWithCode();
  const calls = [];
  const serializedSnapshots = [];
  const action = createContextAction({
    authorizationService: authorizationService(),
    contextDiscoveryService: {
      async discover(issueKey, cloudId, options) {
        calls.push({ issueKey, cloudId, options });
        return structuredClone(snapshot);
      }
    },
    evidenceSerializer: {
      serialize(value, options) {
        serializedSnapshots.push(structuredClone(value));
        return new RovoEvidenceSerializer().serialize(value, options);
      }
    },
    repositoryAssociationRepository: {
      async list(issueKey, owner) {
        calls.push({ listFor: issueKey, owner });
        return [{ issueKey, workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }];
      }
    },
    bitbucketAuthService: {
      async getConnectionStatus() { return { connected: true }; }
    },
    logger: { log() {}, error() {}, warn() {} }
  });

  const result = await action(payload(), invocationContext('account-1'));

  assert.equal(result.success, true);
  assert.equal(calls[0].listFor, 'CL-1');
  assert.equal(calls[0].owner.accountId, 'account-1');
  assert.equal(calls[0].owner.cloudId, CLOUD_ID);
  assert.equal(calls[1].options.identity.accountId, 'account-1');
  assert.equal(calls[1].options.userAssociations.length, 1);
  // Fresh collection with repositories already proved access.
  assert.ok(serializedSnapshots[0].context.codeContext);
});


test('Rovo context action strips non-collected code evidence when disconnected', async () => {
  const snapshot = buildSnapshotWithCode();
  snapshot.context.codeContext.status = 'authorization_required';
  snapshot.context.codeContext.repositories = [];
  const serializedSnapshots = [];
  const action = createContextAction({
    authorizationService: authorizationService(),
    contextDiscoveryService: {
      async discover() { return structuredClone(snapshot); }
    },
    evidenceSerializer: {
      serialize(value, options) {
        serializedSnapshots.push(structuredClone(value));
        return new RovoEvidenceSerializer().serialize(value, options);
      }
    },
    repositoryAssociationRepository: {
      async list() { return []; }
    },
    bitbucketAuthService: {
      async getConnectionStatus() { return { connected: false, reason: 'DISCONNECTED' }; }
    },
    logger: { log() {}, error() {}, warn() {} }
  });

  const result = await action(payload(), invocationContext('account-1'));

  assert.equal(result.success, true);
  assert.equal(serializedSnapshots[0].context.codeContext, null);
  assert.equal(serializedSnapshots[0].sources.bitbucket.status, 'unavailable');
});


test('Rovo identity uses the same installation/cloud context as the panel', () => {

  const context = {
    principal: { accountId: 'account-1' },
    installation: {
      ari: { installationId: 'ari:cloud:ecosystem::installation/inst-1' },
      contexts: [{ cloudId: CLOUD_ID }]
    }
  };

  assert.equal(
    installationIdFromContext(context),
    'ari:cloud:ecosystem::installation/inst-1'
  );

  const identity = resolveRovoIdentity({
    authorization: { accountId: 'account-1' },
    payload: { context: { cloudId: CLOUD_ID } },
    context
  });
  assert.equal(identity.accountId, 'account-1');
  assert.equal(identity.cloudId, CLOUD_ID);
  assert.equal(identity.installationId, 'ari:cloud:ecosystem::installation/inst-1');

  // Fall back to the installation cloud context only if the payload omits it.
  assert.equal(
    resolveRovoIdentity({
      authorization: { accountId: 'account-1' },
      payload: {},
      context
    }).cloudId,
    CLOUD_ID
  );

  // Handler calls must carry the complete trusted identity; otherwise
  // downstream code-access revalidation fails closed or misses disconnect
  // markers keyed by installationId.
  const handlerContext = handlerContextForRovo({
    authorization: { accountId: 'account-1', issueKey: 'CL-1' },
    payload: payload(),
    context
  });
  assert.equal(handlerContext.accountId, 'account-1');
  assert.equal(handlerContext.cloudId, CLOUD_ID);
  assert.equal(
    handlerContext.installationId,
    'ari:cloud:ecosystem::installation/inst-1'
  );
  assert.equal(handlerContext.extension.issue.key, 'CL-1');
});


test('Rovo code action does not double-revalidate a freshly collected code context', async () => {
  const snapshot = buildSnapshotWithCode();
  let authCalls = 0;

  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: {
      async getLatest() { return null; },
      async save() { return { snapshotId: 'snap-fresh', createdAt: NOW() }; }
    },
    contextDiscoveryService: {
      async discover() { return structuredClone(snapshot); }
    },
    repositoryAssociationRepository: { async list() { return []; } },
    bitbucketAuthService: {
      async getConnectionStatus() { authCalls += 1; return { connected: true }; }
    },
    logger: { error() {}, log() {}, warn() {} }
  });

  const result = await action(payload(), invocationContext('account-1'));
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.codeIntelligence.status, 'collected');
  assert.equal(result.codeIntelligence.repositories.length, 1);
  // Collection itself authorized the read; the single status lookup is for
  // the response metadata and never strips freshly collected evidence.
  assert.equal(authCalls, 1);
  assert.equal(result.connectionStatus.connected, true);
});


test('Rovo code action reuses the already-checked snapshot guard result', async () => {
  const snapshot = buildSnapshotWithCode();
  let authCalls = 0;

  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));

    const action = createCodeIntelligenceAction({
      authorizationService: authorizationService(),
      snapshotRepository: {
        async getLatest() {
          return { snapshot, snapshotId: 'snap-1', createdAt: NOW() };
        }
      },
      contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
      repositoryAssociationRepository: { async list() { return []; } },
      bitbucketAuthService: {
        async getConnectionStatus() {
          authCalls += 1;
          return { connected: false, reason: 'AUTHORIZATION_REQUIRED' };
        }
      },
      logger: { error() {}, log() {}, warn() {} }
    });

    const result = await action(payload(), invocationContext('account-1'));
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.codeIntelligence.status, 'collected');
    // The snapshot guard already revalidated access; the later status call
    // is metadata only and does not re-check or strip the evidence.
    assert.equal(authCalls, 1);
    assert.equal(result.codeIntelligence.repositories.length, 1);
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});


test('Rovo snapshot reuse requests recent panel snapshot fallback', async () => {
  const snapshot = buildSnapshotWithCode();
  const guardOptions = [];
  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: {
      async getLatest() {
        return { snapshot, snapshotId: 'snap-1', createdAt: NOW() };
      }
    },
    contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
    repositoryAssociationRepository: { async list() { return []; } },
    bitbucketAuthService: {
      async getConnectionStatus() {
        return { connected: false, reason: 'AUTHORIZATION_REQUIRED' };
      }
    },
    logger: { error() {}, log() {}, warn() {} }
  });

  try {
    setSnapshotCodeAccessChecker(async (identity, options) => {
      guardOptions.push(options);
      return { allowed: options?.allowRecentPanelSnapshot === true };
    });
    const result = await action(payload(), invocationContext('account-1'));
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(guardOptions.length, 1);
    assert.equal(guardOptions[0].allowRecentPanelSnapshot, true);
    assert.equal(result.codeIntelligence.status, 'collected');
    assert.equal(result.codeIntelligence.repositories.length, 1);
    // The panel snapshot validated access even though this Rovo invocation
    // cannot see the provider credential.
    assert.equal(result.connectionStatus.connected, true);
    assert.equal(result.connectionStatus.source, 'recent-panel-snapshot');
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});


test('Rovo change-evidence response contains structured grounded Bitbucket evidence', async () => {
  const snapshot = buildSnapshotWithCode();
  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: {
      async getLatest() {
        return { snapshot, snapshotId: 'snap-1', createdAt: NOW() };
      }
    },
    contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
    repositoryAssociationRepository: { async list() { return []; } },
    bitbucketAuthService: {
      async getConnectionStatus() {
        return {
          connected: true,
          reason: null,
          account: { id: 'bb-1', displayName: 'Dana' }
        };
      }
    },
    logger: { error() {}, log() {}, warn() {} }
  });

  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));
    const result = await action(payload(), invocationContext('account-1'));
    assert.equal(result.success, true, JSON.stringify(result));

    const evidence = result.bitbucketEvidence;
    assert.ok(evidence);
    assert.equal(evidence.issueKey, 'CL-1');
    assert.equal(evidence.connectionStatus.connected, true);
    assert.equal(evidence.connectionStatus.account.displayName, 'Dana');
    assert.equal(evidence.repositories.length, 1);
    assert.equal(evidence.repositories[0].fullName, 'pay/api');
    assert.equal(evidence.pullRequests.length, 1);
    assert.equal(evidence.pullRequests[0].number, 7);
    assert.equal(evidence.pullRequests[0].sourceCommit.length > 0, true);
    assert.equal(evidence.commits.length, 1);
    assert.equal(evidence.commits[0].hash.length > 0, true);
    assert.equal(evidence.changedFiles[0].path, 'src/auth.js');
    assert.ok(evidence.sourceEvidence.files.some(file => file.path === 'src/helper.js'));
    assert.ok(evidence.symbols.some(symbol => symbol.name === 'loginHandler'));
    assert.ok(evidence.symbols.some(symbol => symbol.name === 'helper'));
    assert.ok(evidence.dependencies.some(dep =>
      dep.target === 'src/helper.js' && dep.type === 'RESOLVED'
    ));
    assert.equal(evidence.codeRisks.length, 2);
    assert.ok(Array.isArray(evidence.missingInformation));
    assert.ok(Array.isArray(evidence.retrievalErrors));
    assert.equal(JSON.stringify(result).includes('const secret'), false);
    assert.equal(JSON.stringify(result).includes('supersecret123'), false);
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});


test('Rovo change-evidence reports disconnected and no-association failures explicitly', async () => {
  for (const [reasonCode, sourceStatus, expectedText] of [
    ['DISCONNECTED', 'unavailable', /disconnected/i],
    ['NO_REPOSITORY_ASSOCIATION', 'not_integrated', /repository is associated/i],
    ['RATE_LIMITED', 'failed', /rate-limited/i]
  ]) {
    const snapshot = buildSnapshotWithCode({ codeContext: null });
    snapshot.sources.bitbucket = {
      status: sourceStatus,
      retrievedAt: null,
      provider: 'bitbucket',
      reasonCode
    };

    const action = createCodeIntelligenceAction({
      authorizationService: authorizationService(),
      snapshotRepository: {
        async getLatest() {
          return { snapshot, snapshotId: 'snap-1', createdAt: NOW() };
        }
      },
      contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
      repositoryAssociationRepository: { async list() { return []; } },
      bitbucketAuthService: {
        async getConnectionStatus() {
          return {
            connected: reasonCode !== 'DISCONNECTED',
            reason: reasonCode === 'DISCONNECTED' ? 'DISCONNECTED' : null
          };
        }
      },
      logger: { error() {}, log() {}, warn() {} }
    });

    const result = await action(payload(), invocationContext('account-1'));
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.codeIntelligence.status, sourceStatus);
    assert.match(result.codeIntelligence.explanation, expectedText);
    assert.equal(result.bitbucketEvidence.repositories.length, 0);
    assert.ok(result.bitbucketEvidence.missingInformation.some(item => item.code === reasonCode));
    assert.ok(result.bitbucketEvidence.retrievalErrors.some(item => item.code === reasonCode));
  }
});


test('Reused stored snapshots regain persistence identity for analyzer results', async () => {
  const snapshot = buildSnapshotWithCode();
  delete snapshot.persistence;
  const repository = {
    async getLatest() {
      return {
        snapshot,
        snapshotId: 'snap-stored',
        createdAt: NOW(),
        expiresAt: new Date(Date.now() + 3600000).toISOString()
      };
    }
  };
  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));
    const resolved = await resolveAnalysisSnapshot({
      module: 'M1',
      authorization: { accountId: 'viewer', issueKey: 'CL-1', issueId: 'id-CL-1' },
      payload: payload(),
      context: invocationContext(),
      snapshotRepository: repository,
      contextDiscoveryService: { async discover() { throw new Error('should reuse'); } }
    });
    assert.equal(resolved.failure, undefined);
    assert.equal(resolved.snapshotId, 'snap-stored');
    assert.equal(resolved.snapshot.persistence.status, 'persisted');
    assert.equal(resolved.snapshot.persistence.snapshotId, 'snap-stored');
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});


test('Rovo code action compactly trims oversized evidence instead of failing', async () => {
  const base = buildCodeContext();
  const huge = buildCodeContext({
    changedFiles: Array.from({ length: 30 }, (_, index) => ({
      ...base.changedFiles[0],
      id: `file-${index}`,
      path: `src/file-${index}.js`
    })),
    findings: Array.from({ length: 20 }, (_, index) => ({
      ...base.findings[0],
      id: `finding-${index}`,
      title: `Finding ${index}`,
      description: 'Detailed deterministic risk description. '.repeat(4)
    })),
    dependencies: Array.from({ length: 20 }, (_, index) => ({
      ...base.dependencies[0],
      id: `dep-${index}`,
      targetPath: `src/dep-${index}.js`
    })),
    symbols: Array.from({ length: 40 }, (_, index) => ({
      ...base.symbols[0],
      id: `symbol-${index}`,
      name: `symbol${index}`
    })),
    changedSymbols: Array.from({ length: 40 }, (_, index) => ({
      ...base.changedSymbols[0],
      symbolId: `symbol-${index}`,
      name: `symbol${index}`
    })),
    historicalChanges: Array.from({ length: 10 }, (_, index) => ({
      ...base.historicalChanges[0],
      id: `history-${index}`
    })),
    coverage: { ...base.coverage, symbolsExtracted: 40 }
  });
  const snapshot = buildSnapshotWithCode({ codeContext: huge });
  const action = createCodeIntelligenceAction({
    authorizationService: authorizationService(),
    snapshotRepository: {
      async getLatest() {
        return { snapshot, snapshotId: 'snap-huge', createdAt: NOW() };
      }
    },
    contextDiscoveryService: { async discover() { throw new Error('should reuse'); } },
    repositoryAssociationRepository: { async list() { return []; } },
    bitbucketAuthService: { async getConnectionStatus() { return { connected: true }; } },
    maxResponseBytes: 50000,
    logger: { error() {}, log() {}, warn() {} }
  });

  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));
    const result = await action(payload(), invocationContext('account-1'));
    assert.equal(result.success, true, JSON.stringify(result).slice(0, 300));
    assert.equal(result.execution.responseCompacted, true);
    assert.equal(result.codeIntelligence.summary.responseCompacted, true);
    assert.ok(result.codeIntelligence.changedFiles.length < 30);
    assert.equal(
      result.bitbucketEvidence.changedFiles.length,
      result.codeIntelligence.changedFiles.length
    );
    assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 50000);
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});


test('Stored snapshot reuse is revalidated through the code-access hook', async () => {
  const snapshot = buildSnapshotWithCode();
  const repository = {
    async getLatest() {
      return {
        snapshot,
        snapshotId: 'snap-1',
        createdAt: NOW()
      };
    }
  };
  const common = {
    module: 'M2',
    authorization: { accountId: 'viewer', issueKey: 'CL-1', issueId: 'id-CL-1' },
    payload: payload(),
    context: invocationContext(),
    snapshotRepository: repository,
    contextDiscoveryService: { async discover() { throw new Error('should reuse'); } }
  };

  try {
    setSnapshotCodeAccessChecker(async () => ({ allowed: false, reasonCode: 'DISCONNECTED' }));
    const denied = await resolveAnalysisSnapshot(common);
    assert.equal(denied.failure, undefined);
    assert.equal(denied.snapshot.context.codeContext, null);
    assert.equal(denied.snapshot.sources.bitbucket.status, 'unavailable');

    setSnapshotCodeAccessChecker(async () => ({ allowed: true }));
    const allowed = await resolveAnalysisSnapshot(common);
    assert.ok(allowed.snapshot.context.codeContext);
  } finally {
    setSnapshotCodeAccessChecker(null);
  }
});
