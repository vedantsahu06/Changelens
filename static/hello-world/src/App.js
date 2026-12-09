
import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

function App() {
  const [issue, setIssue] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchIssue = async () => {
    try {
      setLoading(true);
      setError(null);

      const result = await invoke('fetchIssue');

      setIssue(result);
    } catch (err) {
      console.error('Failed to retrieve issue:', err);
      setError(err.message || 'Failed to retrieve Jira issue data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchIssue();
  }, []);

  return (
    <main style={{ padding: '16px' }}>
      <h2>ChangeLens</h2>

      <p>Context Discovery Engine - Foundation Test</p>

      <hr style={{ margin: '16px 0' }} />

      {loading && <p>Retrieving Jira issue data...</p>}

      {error && (
        <p style={{ color: '#AE2E24' }}>
          {error}
        </p>
      )}

      {!loading && !error && issue && (
        <>
          <p style={{ color: '#216E4E', fontWeight: 'bold' }}>
            Jira connection successful.
          </p>

          <p><strong>Issue Key:</strong> {issue.key}</p>
          <p><strong>Summary:</strong> {issue.summary}</p>
          <p><strong>Type:</strong> {issue.issueType}</p>
          <p><strong>Status:</strong> {issue.status}</p>
          <p><strong>Priority:</strong> {issue.priority}</p>
          <p><strong>Assignee:</strong> {issue.assignee}</p>

          <h4>Labels</h4>

          {issue.labels.length > 0 ? (
            <ul>
              {issue.labels.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          ) : (
            <p>No labels assigned.</p>
          )}
        </>
      )}

      <button
        onClick={fetchIssue}
        disabled={loading}
        style={{
          marginTop: '16px',
          padding: '8px 16px',
          cursor: loading ? 'default' : 'pointer'
        }}
      >
        {loading ? 'Loading...' : 'Refresh Context'}
      </button>
    </main>
  );
}

export default App;
