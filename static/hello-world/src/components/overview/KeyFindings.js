import React, { useState } from 'react';


function FindingIcon({ type }) {

  return (

    <svg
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

      {type === 'historical' ? (

        <>

          <path d="M3 3v6h6" />

          <path d="M3 9a9 9 0 1 1 2 9" />

          <path d="M12 7v5l3 2" />

        </>

      ) : type === 'incident' ? (

        <>

          <path d="M10.3 4.5 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.5a2 2 0 0 0-3.4 0z" />

          <path d="M12 9v4" />

          <path d="M12 17h.01" />

        </>

      ) : (

        <>

          <circle cx="12" cy="12" r="9" />

          <path d="M12 8v5" />

          <path d="M12 16h.01" />

        </>

      )}

    </svg>

  );

}


export default function KeyFindings({
  findings = [],
  onExplore
}) {

  const [showAll, setShowAll] =
    useState(false);


  const visibleFindings = showAll
    ? findings
    : findings.slice(0, 4);


  return (

    <section className="cl-findings">

      <h3 className="cl-section-heading">

        Key findings

      </h3>

      {findings.length === 0 && (

        <p className="cl-empty-text">

          Nothing needs attention: no blockers,
          open incidents or past failures were
          found in the available context.

        </p>

      )}

      <div className="cl-finding-list">

        {visibleFindings.map(finding => (

          <button
            type="button"
            key={finding.id}

            className="cl-finding-row"

            onClick={() =>
              onExplore?.(finding)
            }
          >

            <span
              className={
                `cl-finding-icon cl-tone-${finding.severity}`
              }
            >

              <FindingIcon type={finding.type} />

            </span>

            <span className="cl-finding-content">

              <span className="cl-finding-title-row">

                <strong>

                  {finding.title}

                </strong>

                {finding.severityLabel && (

                  <span
                    className={
                      `cl-severity-pill cl-severity-${finding.riskLevel || 'unknown'}`
                    }
                  >

                    {finding.severityLabel}

                  </span>

                )}

              </span>

              <span>

                {finding.description}

              </span>

            </span>

            <span
              className="cl-finding-chevron"
              aria-hidden="true"
            >
              ›
            </span>

          </button>

        ))}

      </div>

      {findings.length > 4 && (

        <button
          type="button"
          className="cl-text-button"

          onClick={() =>
            setShowAll(current => !current)
          }

          aria-expanded={showAll}
        >

          {showAll
            ? 'Show fewer findings'
            : `View all ${findings.length} findings`}

        </button>

      )}

    </section>

  );

}