import {
  getBitbucketConnection,
  authorizeBitbucket,
  disconnectBitbucket,
  getRepositoryAssociations,
  saveRepositoryAssociation,
  removeRepositoryAssociation,
  getCodeIntelligence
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

test('code intelligence bridge does not expose raw provider errors', async () => {
  mockInvoke.mockRejectedValueOnce(new Error('internal backend stack'));
  await expect(getCodeIntelligence()).rejects.toThrow('Code intelligence context could not be loaded.');
});
