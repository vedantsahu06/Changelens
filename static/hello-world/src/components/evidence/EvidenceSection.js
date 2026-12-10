import React from 'react';

export default function EvidenceSection({
  id,
  title,
  subtitle,
  icon,
  expanded = false,
  onToggle,
  children
}) {

  return (

    <section className="cl-evidence-section">

      <button

        type="button"

        id={`cl-evidence-button-${id}`}

        className="cl-evidence-section-header"

        aria-expanded={expanded}

        aria-controls={`cl-evidence-content-${id}`}

        onClick={onToggle}

      >

        {icon && (

          <span
            className="cl-evidence-section-icon"
            aria-hidden="true"
          >
            {icon}
          </span>

        )}

        <span className="cl-evidence-section-heading">

          <strong>{title}</strong>

          {subtitle && (

            <span>{subtitle}</span>

          )}

        </span>

        <svg

          width="18"

          height="18"

          viewBox="0 0 24 24"

          fill="none"

          stroke="currentColor"

          strokeWidth="1.8"

          strokeLinecap="round"

          strokeLinejoin="round"

          className={
            `cl-evidence-chevron ${
              expanded
                ? 'cl-evidence-chevron-open'
                : ''
            }`
          }

          aria-hidden="true"

        >

          <path d="m6 9 6 6 6-6" />

        </svg>

      </button>


      <div

        id={`cl-evidence-content-${id}`}

        role="region"

        aria-labelledby={`cl-evidence-button-${id}`}

        className="cl-evidence-section-content"

        hidden={!expanded}

      >

        {children}

      </div>

    </section>

  );

}