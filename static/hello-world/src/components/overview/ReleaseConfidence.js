import React, { useEffect, useState } from 'react';


// Pill styles reuse the Overview severity pills.
const PILL_CLASS = {
  blocker: 'cl-severity-high',
  warning: 'cl-severity-medium',
  unknown: 'cl-severity-unknown',
  advisory: '',
  passed: ''
};


/**
 * Overview card for M5 — Release Confidence.
 *
 * Shows the backend's readiness verdict, the readiness score with what it
 * means (a weighted completion measure, never a probability), the gate
 * counts, completion by area and the most serious open conditions.
 * Selecting a condition opens its reasoning in the Evidence tab.
 */
export default function ReleaseConfidence({
  model,
  onExplore,
  onOpenAssessment
}) {

  const [displayScore, setDisplayScore] = useState(0);

  useEffect(() => {
    if (!model || model.status !== 'ready') return undefined;

    const target = Math.max(0, Math.min(100, model.score));
    const reduceMotion = window.matchMedia
      ?.('(prefers-reduced-motion: reduce)').matches;

    if (reduceMotion) {
      setDisplayScore(target);
      return undefined;
    }

    let frame;
    const start = performance.now();
    const duration = 650;

    setDisplayScore(0);
    frame = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplayScore(Math.round(eased * target));
      if (t < 1) frame = requestAnimationFrame(tick);
    });

    return () => cancelAnimationFrame(frame);
  }, [model?.status, model?.score]);

  if (!model) return null;

  return (

    <section className="cl-release" aria-label="Release confidence">

      <div className="cl-release-heading">

        <span className="cl-section-eyebrow">RELEASE CONFIDENCE</span>

        {model.status === 'ready' && (

          <span className={`cl-release-verdict cl-release-verdict--${model.tone}`}>

            {model.verdictLabel}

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

          <div className="cl-release-score-row">

            <div
              className="cl-release-score"
              title={model.scoreMeaning}
            >

              <strong>{displayScore}</strong>

              <span>/ 100 readiness</span>

            </div>

            <div
              className="cl-release-bar"
              role="img"
              aria-label={`Readiness ${model.score} out of 100`}
            >

              <span
                className={`cl-release-bar-fill cl-release-bar-fill--${model.tone}`}
                style={{ width: `${Math.max(0, Math.min(100, model.score))}%` }}
              />

            </div>

          </div>


          <p className="cl-release-headline">

            {model.headline}

          </p>

          {model.blockerSentence && (

            <p className="cl-release-note">

              {model.blockerSentence}

            </p>

          )}


          <div className="cl-release-counts">

            <span className={model.counts.blockers > 0 ? 'cl-tone-danger' : ''}>
              <strong>{model.counts.blockers}</strong> {model.counts.blockers === 1 ? 'blocks' : 'block'} release
            </span>

            <span className={model.counts.warnings > 0 ? 'cl-tone-warning' : ''}>
              <strong>{model.counts.warnings}</strong> should be cleared first
            </span>

            <span className={model.counts.unverified > 0 ? 'cl-tone-warning' : ''}>
              <strong>{model.counts.unverified}</strong> not verified
            </span>

            <span className={model.counts.passed > 0 ? 'cl-tone-success' : ''}>
              <strong>{model.counts.passed}</strong> passed
            </span>

          </div>


          <div className="cl-release-dimensions">

            {model.dimensions.map(dimension => (

              <div key={dimension.id} className="cl-release-dimension" title={dimension.hint}>

                <span className="cl-release-dimension-label">

                  {dimension.label}

                  <em>{dimension.weight}%</em>

                </span>

                <span className="cl-release-dimension-bar" aria-hidden="true">

                  <span
                    className={`cl-release-bar-fill cl-release-bar-fill--${dimension.tone}`}
                    style={{ width: `${dimension.empty ? 0 : dimension.completion}%` }}
                  />

                </span>

                <span className={`cl-release-dimension-value${dimension.empty ? ' cl-release-dimension-value--empty' : ''}`}>

                  {dimension.valueLabel}

                </span>

              </div>

            ))}

          </div>


          {model.conditions.length > 0 && (

            <div className="cl-finding-list">

              {model.conditions.map(condition => (

                <button
                  type="button"
                  key={condition.id}
                  className="cl-finding-row"
                  onClick={() => onExplore?.(condition)}
                >

                  <span className={`cl-mitigation-rank cl-tone-${condition.tone}`} aria-hidden="true">

                    {condition.gate === 'blocker' ? '!' : condition.gate === 'unknown' ? '?' : '›'}

                  </span>

                  <span className="cl-finding-content">

                    <span className="cl-finding-title-row">

                      <strong>{condition.title}</strong>

                      <span className={`cl-severity-pill ${PILL_CLASS[condition.gate] || ''}`}>

                        {condition.gateLabel}

                      </span>

                    </span>

                    {condition.clearedBy && (

                      <span>Cleared when: {condition.clearedBy}</span>

                    )}

                  </span>

                  <span className="cl-finding-chevron" aria-hidden="true">›</span>

                </button>

              ))}

            </div>

          )}


          <button
            type="button"
            className="cl-text-button"
            onClick={() => onOpenAssessment?.()}
          >

            {model.remaining > 0
              ? `View the full assessment (${model.remaining} more condition${model.remaining === 1 ? '' : 's'})`
              : 'View the full assessment and how the score is calculated'}

          </button>


          {model.reassessment && (

            <p className="cl-release-note">{model.reassessment}</p>

          )}

          <p className="cl-mitigations-note">

            The score ranks how much known work is done; it is not a probability of a successful release.
            {' '}The release decision belongs to an authorised engineer.

          </p>

        </>

      )}

    </section>

  );

}
