import React from 'react';

export default function LoadingState() {

  return (

    <div
      className="cl-loading-state"
      role="status"
      aria-live="polite"
    >

      <div
        className="cl-skeleton"
        aria-hidden="true"
      >

        <span className="cl-skeleton-line cl-skeleton-line--title" />
        <span className="cl-skeleton-line" />
        <span className="cl-skeleton-line cl-skeleton-line--short" />

        <div className="cl-skeleton-cards">
          <span className="cl-skeleton-card" />
          <span className="cl-skeleton-card" />
          <span className="cl-skeleton-card" />
          <span className="cl-skeleton-card" />
        </div>

      </div>

      <h3>Discovering engineering context</h3>

      <p>
        Collecting dependencies, incidents,
        documentation and historical knowledge.
      </p>

    </div>

  );

}
