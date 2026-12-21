import React, { useState } from 'react';

import { useBitbucketConnection } from '../../hooks/useBitbucketConnection';
import '../../styles/codeIntelligence.css';


function connectionLabel(connection, connected) {
  if (connected) {
    return connection?.account?.displayName
      ? `Connected as ${connection.account.displayName}`
      : 'Bitbucket is connected';
  }
  if (connection?.reason === 'DISCONNECTED') return 'Bitbucket access is disconnected in ChangeLens';
  return 'Bitbucket is not connected';
}


/**
 * Panel controls for the optional read-only Bitbucket Code Intelligence
 * subsystem. All provider text is rendered as escaped React text.
 */
export default function CodeIntelligenceConnectionCard({
  snapshot,
  onContextChanged
}) {

  const {
    connection,
    associations,
    loading,
    busy,
    error,
    connected,
    connect,
    disconnect,
    addAssociation,
    removeAssociation
  } = useBitbucketConnection();

  const [workspace, setWorkspace] = useState('');
  const [repositorySlug, setRepositorySlug] = useState('');
  const [selectedRef, setSelectedRef] = useState('main');
  const [formError, setFormError] = useState(null);

  const codeContext = snapshot?.context?.codeContext || null;
  const source = snapshot?.sources?.bitbucket || null;

  async function handleConnect() {
    await connect();
    onContextChanged?.();
  }

  async function handleDisconnect() {
    await disconnect();
    onContextChanged?.();
  }

  async function handleSaveAssociation(event) {
    event.preventDefault();
    setFormError(null);

    if (!workspace.trim() || !repositorySlug.trim() || !selectedRef.trim()) {
      setFormError('Enter a workspace, repository slug and branch or commit.');
      return;
    }

    const saved = await addAssociation({
      workspace: workspace.trim(),
      repositorySlug: repositorySlug.trim(),
      selectedRef: selectedRef.trim()
    });

    if (saved) {
      setWorkspace('');
      setRepositorySlug('');
      setSelectedRef('main');
      onContextChanged?.();
    }
  }

  async function handleRemoveAssociation(association) {
    const removed = await removeAssociation({
      workspace: association.workspace,
      repositorySlug: association.repositorySlug
    });
    if (removed) onContextChanged?.();
  }

  return (
    <section className="cl-code-card" aria-labelledby="cl-code-card-title">

      <div className="cl-code-card-head">
        <div>
          <span className="cl-section-eyebrow">M0 Code Intelligence</span>
          <h3 id="cl-code-card-title">Bitbucket code evidence</h3>
          <p>
            Optional, read-only repository intelligence for this change.
            Source code is never executed and tokens are never stored in this panel.
          </p>
        </div>

        <span
          className={
            connected
              ? 'cl-code-status cl-code-status--connected'
              : 'cl-code-status'
          }
        >
          {loading ? 'Checking connection...' : connectionLabel(connection, connected)}
        </span>
      </div>

      <div className="cl-code-actions">
        {!connected && (
          <button
            type="button"
            className="cl-primary-button"
            disabled={loading || busy}
            onClick={handleConnect}
          >
            {busy ? 'Connecting...' : 'Connect Bitbucket'}
          </button>
        )}

        {connected && (
          <button
            type="button"
            className="cl-code-secondary-button"
            disabled={busy}
            onClick={handleDisconnect}
          >
            {busy ? 'Disconnecting...' : 'Disconnect Bitbucket'}
          </button>
        )}

        <span className="cl-code-muted">
          {connected
            ? 'You can revoke the provider grant completely from Atlassian connected apps.'
            : 'Only repositories you can access in Bitbucket are readable.'}
        </span>
      </div>

      {error && (
        <p className="cl-code-error" role="alert">{error}</p>
      )}

      <div className="cl-code-associations">
        <h4>Repository associations</h4>
        <p className="cl-code-muted">
          Jira pull request links to Bitbucket are detected automatically.
          Add a workspace, repository and immutable branch or commit when no pull request is linked.
        </p>

        <form className="cl-code-form" onSubmit={handleSaveAssociation}>
          <label>
            Workspace
            <input
              type="text"
              value={workspace}
              onChange={event => setWorkspace(event.target.value)}
              placeholder="workspace"
              autoComplete="off"
              maxLength={100}
            />
          </label>

          <label>
            Repository
            <input
              type="text"
              value={repositorySlug}
              onChange={event => setRepositorySlug(event.target.value)}
              placeholder="repository-slug"
              autoComplete="off"
              maxLength={100}
            />
          </label>

          <label>
            Branch or commit
            <input
              type="text"
              value={selectedRef}
              onChange={event => setSelectedRef(event.target.value)}
              placeholder="main or commit hash"
              autoComplete="off"
              maxLength={255}
            />
          </label>

          <button
            type="submit"
            className="cl-code-secondary-button"
            disabled={busy}
          >
            Save repository
          </button>
        </form>

        {formError && (
          <p className="cl-code-error" role="alert">{formError}</p>
        )}

        {associations.length === 0 ? (
          <p className="cl-code-muted">No manual repository association is stored for this issue.</p>
        ) : (
          <ul className="cl-code-association-list">
            {associations.map(association => (
              <li key={`${association.workspace}/${association.repositorySlug}`}>
                <span>
                  <strong>{association.workspace}/{association.repositorySlug}</strong>
                  {' '}at {association.selectedRef}
                </span>
                <button
                  type="button"
                  className="cl-code-link-button"
                  disabled={busy}
                  onClick={() => handleRemoveAssociation(association)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {codeContext ? (
        <div className="cl-code-summary">
          <h4>Latest collected code context</h4>
          <div className="cl-code-summary-grid">
            <span><strong>{codeContext.changedFiles?.length || 0}</strong> changed files</span>
            <span><strong>{codeContext.changedSymbols?.length || 0}</strong> changed symbols</span>
            <span><strong>{codeContext.findings?.length || 0}</strong> code risk findings</span>
            <span><strong>{codeContext.coverage?.filesAnalyzed || 0}</strong> files analysed</span>
          </div>
          {codeContext.status !== 'collected' && (
            <p className="cl-code-muted">
              Collection status: {codeContext.status}. Open Evidence to review coverage and limitations.
            </p>
          )}
        </div>
      ) : (
        <p className="cl-code-muted">
          {source?.reasonCode === 'NO_REPOSITORY_ASSOCIATION'
            ? 'No Bitbucket repository is associated with this issue yet.'
            : 'No authorized Bitbucket code context is available for the latest snapshot.'}
        </p>
      )}

    </section>
  );
}
