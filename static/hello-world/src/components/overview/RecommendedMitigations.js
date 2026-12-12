import React from 'react';


// Pill styles reuse the Overview severity pills.
const PILL_CLASS = {
  P1: 'cl-severity-high',
  P2: 'cl-severity-medium',
  P3: '',
  done: ''
};


/**
 * Overview card for M4 — Remediation Intelligence.
 *
 * Shows the prioritised mitigation actions and the recommended approach,
 * exactly as the backend module ranked them. Selecting an action opens
 * its rationale in the Evidence tab.
 */
export default function RecommendedMitigations({
  model,
  onExplore,
  onOpenPlan
}) {

  if (!model) return null;

  return (

    <section className="cl-findings cl-mitigations" aria-label="Recommended mitigations">

      <div className="cl-mitigations-heading">

        <h3 className="cl-section-heading">

          Recommended mitigations

        </h3>

        {model.status === 'ready' && (

          <span className={`cl-mitigations-risk cl-tone-${model.tone}`}>

            Remaining risk: {model.residualRiskLabel}

          </span>

        )}

      </div>


      {model.status !== 'ready' && (

        <p className="cl-empty-text" role="status">

          {model.message}

        </p>

      )}


      {model.status === 'ready' && (

        <>

          {model.headline && (

            <p className="cl-mitigations-headline">

              {model.headline}

              {model.strategy?.complement && model.strategy.name
                ? ' Contain the impact during rollout alongside it.'
                : ''}

            </p>

          )}


          {model.actions.length === 0 && (

            <p className="cl-empty-text">

              {model.counts.risks === 0
                ? 'No risks needing mitigation were found in the available context.'
                : 'Every identified risk is covered by completed work. Verify it before release.'}

            </p>

          )}


          <div className="cl-finding-list">

            {model.actions.map(action => (

              <button
                type="button"
                key={action.id}
                className="cl-finding-row"
                onClick={() => onExplore?.(action)}
              >

                <span className={`cl-mitigation-rank cl-tone-${action.tone}`} aria-hidden="true">

                  {action.level === 'P1' ? '!' : '›'}

                </span>

                <span className="cl-finding-content">

                  <span className="cl-finding-title-row">

                    <strong>{action.title}</strong>

                    <span className={`cl-severity-pill ${PILL_CLASS[action.level] || ''}`}>

                      {action.priorityLabel}

                    </span>

                  </span>

                  <span>{action.why}</span>

                  <span className="cl-mitigation-meta">

                    {action.statusLabel}

                    {action.owner ? ` · Suggested owner: ${action.owner}` : ''}

                  </span>

                </span>

                <span className="cl-finding-chevron" aria-hidden="true">›</span>

              </button>

            ))}

          </div>


          <button
            type="button"
            className="cl-text-button"
            onClick={() => onOpenPlan?.()}
          >

            {model.remaining > 0
              ? `View the full plan (${model.remaining} more action${model.remaining === 1 ? '' : 's'})`
              : 'View the full plan and strategy comparison'}

          </button>

          {model.partial && (

            <p className="cl-mitigations-note">

              Some inputs were incomplete, so the plan may miss risks. See the limitations in the plan.

            </p>

          )}

        </>

      )}

    </section>

  );

}
