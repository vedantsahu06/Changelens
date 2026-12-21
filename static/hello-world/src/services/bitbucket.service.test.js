import {
  getBitbucketConnection,
  authorizeBitbucket,
  disconnectBitbucket,
  getRepositoryAssociations,
  saveRepositoryAssociation,
  removeRepositoryAssociation,
  getCodeIntelligence,
  isExpectedBitbucketAuthorizationInterruption
} from './bitbucket.service';

const mockInvoke = jest.fn();

jest.mock('@forge/bridge', () => ({
  invoke: (...args) => mockInvoke(...args)
}));

beforeEach(() => {
  mockInvoke.mockReset();
});

test('connection calls use trusted resolver names and never send tokens', async () => {
  mockInvoke.mockResolvedValue({ success: true, provider: 'bitbucket', connected: true });

  await getBitbucketConnection();
  await authorizeBitbucket();
  await disconnectBitbucket();

  expect(mockInvoke.mock.calls.map(call => call[0])).toEqual([
    'getBitbucketConnection',
    'authorizeBitbucket',
    'disconnectBitbucket'
  ]);
  expect(JSON.stringify(mockInvoke.mock.calls)).not.toMatch(/token|secret|password/i);
});

test('association calls validate responses and send only repository coordinates', async () => {
  mockInvoke
    .mockResolvedValueOnce({ success: true, associations: [{ workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' }] })
    .mockResolvedValueOnce({ success: true, association: { workspace: 'pay', repositorySlug: 'api', selectedRef: 'main' } })
    .mockResolvedValueOnce({ success: true, removed: true });

  const list = await getRepositoryAssociations();
  expect(list).toHaveLength(1);

  await saveRepositoryAssociation({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  });
  expect(mockInvoke).toHaveBeenLastCalledWith('saveRepositoryAssociation', {
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  });

  await removeRepositoryAssociation({ workspace: 'pay', repositorySlug: 'api' });
  expect(mockInvoke).toHaveBeenLastCalledWith('removeRepositoryAssociation', {
    workspace: 'pay',
    repositorySlug: 'api'
  });
});

test('invalid association responses and bridge errors fail safely', async () => {
  mockInvoke.mockResolvedValueOnce({ success: false, error: { message: 'Invalid association.' } });
  await expect(saveRepositoryAssociation({
    workspace: 'pay',
    repositorySlug: 'api',
    selectedRef: 'main'
  })).rejects.toThrow('Invalid association.');

  mockInvoke.mockRejectedValueOnce(new Error('resolver failed'));
  await expect(getRepositoryAssociations()).rejects.toThrow('Unable to load repository associations.');
});

test('expected Forge requestCredentials interruption is not shown as an authorization failure', async () => {
  const expected = Object.assign(new Error('Authentication Required'), {
    name: 'NEEDS_AUTHENTICATION_ERR',
    code: 'NEEDS_AUTHENTICATION_ERR',
    options: { isExpectedError: true }
  });

  mockInvoke.mockRejectedValueOnce(expected);
  const pending = await authorizeBitbucket();
  expect(pending).toEqual({
    success: true,
    provider: 'bitbucket',
    connected: false,
    pendingAuthorization: true,
    reason: 'AUTHORIZATION_PENDING'
  });

  assertExpected(pending.pendingAuthorization === true);

  // Bridge/serialized forms of the same platform control error are handled.
  mockInvoke.mockRejectedValueOnce(new Error('NEEDS_AUTHENTICATION_ERR'));
  expect((await authorizeBitbucket()).pendingAuthorization).toBe(true);
  assertExpected(isExpectedBitbucketAuthorizationInterruption(expected));
});


test('genuine OAuth/provider failures still surface a safe authorization error', async () => {
  mockInvoke.mockRejectedValueOnce(Object.assign(
    new Error('provider secret detail'),
    { name: 'PROXY_ERR', options: { isExpectedError: false } }
  ));

  await expect(authorizeBitbucket()).rejects.toThrow('Unable to start Bitbucket authorization.');

  mockInvoke.mockRejectedValueOnce(new Error('invalid_client secret'));
  await expect(authorizeBitbucket()).rejects.toMatchObject({
    message: 'Unable to start Bitbucket authorization.',
    safe: true
  });
  assertExpected(isExpectedBitbucketAuthorizationInterruption(
    Object.assign(new Error('provider failure'), { name: 'PROXY_ERR' })
  ) === false);
});


function assertExpected(condition) {
  if (!condition) {
    throw new Error('Expected Forge authorization interruption to be recognized.');
  }
}


test('code intelligence bridge does not expose raw provider errors', async () => {
  mockInvoke.mockRejectedValueOnce(new Error('internal backend stack'));
  await expect(getCodeIntelligence()).rejects.toThrow('Code intelligence context could not be loaded.');
});
