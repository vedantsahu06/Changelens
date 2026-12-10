import React from 'react';

export default function LoadingState() {

  return (

    <div
      className="cl-loading-state"
      role="status"
      aria-live="polite"
    >

      <div
        className="cl-loading-spinner"
        aria-hidden="true"
      />

      <h3>Discovering engineering context</h3>

      <p>
        Collecting dependencies, incidents,
        documentation and historical knowledge.
      </p>

    </div>

  );
}