import React from 'react';

export default function ErrorState({
  error,
  stale = false,
  onRetry,
  loading = false
}) {

  return (

    <div
      className="cl-error-state"
      role="alert"
    >

      <strong>
        {stale
          ? 'Context refresh failed'
          : 'Context discovery failed'}
      </strong>

      <p>
        {error || 'An unexpected error occurred.'}
      </p>

      {stale && (
        <p>
          The displayed context is from the last
          successful discovery and may be outdated.
        </p>
      )}

      {onRetry && (

        <button
          type="button"
          className="cl-primary-button"
          onClick={onRetry}
          disabled={loading}
        >
          Retry
        </button>

      )}

    </div>

  );
}