import React, { useEffect, useState } from 'react';

export default function AppHeader({
  snapshot,
  loading,
  onRefresh
}) {

  const issue = snapshot?.context?.jira?.issue;

  // Collapse the banner to a compact bar once the panel is scrolled.
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    function onScroll() {
      setCompact(window.scrollY > 56);
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={
        compact ? 'cl-header cl-header--compact' : 'cl-header'
      }
    >

      <div className="cl-header-top">

        <div className="cl-brand">

          <div className="cl-logo">

            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M8 3H3v5" />
              <path d="M16 3h5v5" />
              <path d="M3 16v5h5" />
              <path d="M21 16v5h-5" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1.5" />
            </svg>

          </div>

          <div>

            <h1 className="cl-brand-title">
              ChangeLens
            </h1>

            <p className="cl-brand-subtitle">
              Engineering Change Intelligence
            </p>

          </div>

        </div>

        <button
          type="button"
          className="cl-refresh-button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Refresh engineering context"
          title="Refresh engineering context"
        >

          <svg
            className={loading ? 'cl-spinning' : ''}
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M20 11a8 8 0 0 0-14-5L3 9" />
            <path d="M3 4v5h5" />
            <path d="M4 13a8 8 0 0 0 14 5l3-3" />
            <path d="M21 20v-5h-5" />
          </svg>

        </button>

      </div>

      {issue && (

        <div className="cl-issue-heading">

          <div className="cl-issue-meta">

            <span>{issue.key}</span>

            <span className="cl-meta-dot">·</span>

            <span>
              {snapshot.context.jira.project?.name}
            </span>

          </div>

          <h2 className="cl-issue-title">
            {issue.summary}
          </h2>

        </div>

      )}

    </header>
  );
}