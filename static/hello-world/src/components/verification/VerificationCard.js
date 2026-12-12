import React, { useMemo, useState } from 'react';

import VerificationItem from './VerificationItem';

import { useVerificationActions } from '../../hooks/useVerificationActions';

import { selectVerification } from '../../utils/verificationSelectors';

import '../../styles/mitigation.css';

import '../../styles/verification.css';


/**
 * Overview card for S2 — Verification Engine.
 *
 * Shows how many planned actions are verified, what needs a person now
 * (failed verification to reassess, finished work to verify, work that
 * cannot be read), what is still being worked on, and what is verified,
 * with the proof. Only verified work counts as mitigating its risk in the
 * mitigation plan and the release verdict.
 */
export default function VerificationCard({ verification, mitigation, onChanged, onOpenEvidence }) {

  const model = useMemo(
    () => selectVerification(verification, mitigation),
    [verification, mitigation]
  );

  const actions = useVerificationActions(onChanged);

  // Work still in progress has nothing to verify yet: collapsed by default.
  const [showWaiting, setShowWaiting] = useState(false);

  // Nothing to show before a plan is approved: the plan card explains it.
  if (model.status === 'inactive' || model.status === 'loading') return null;

  if (model.status === 'unavailable') {
    return (
      <section className="cl-plan" aria-label="Verification">
        <div className="cl-plan-heading"><h3 className="cl-section-heading">Verification</h3></div>
        <p className="cl-empty-text" role="status">{model.message}</p>
      </section>
    );
  }


  return (

    <section className="cl-plan" aria-label="Verification" aria-busy={Boolean(mitigation?.reloading)}>

      <div className="cl-plan-heading">
        <h3 className="cl-section-heading">Verification</h3>
        <span className={`cl-plan-stage cl-plan-stage--${model.stageTone}`}>{model.stageLabel}</span>
      </div>

      <div className="cl-release-score-row">
        <div className="cl-release-score">
          <strong>{model.verified}/{model.total}</strong>
          <span>verified</span>
        </div>
        <div className="cl-release-bar" role="progressbar" aria-valuenow={model.progressPercent} aria-valuemin={0} aria-valuemax={100} aria-label="Planned actions verified">
          <span className={`cl-release-bar-fill cl-release-bar-fill--${model.stage === 'verified' ? 'success' : model.stage === 'needs-reassessment' ? 'danger' : 'warning'}`} style={{ width: `${model.progressPercent}%` }} />
        </div>
      </div>

      <p className="cl-plan-headline">{model.headline}</p>

      {model.chips.length > 0 && (
        <div className="cl-plan-chips">
          {model.chips.map(item => <span key={item.id} className={`cl-plan-chip cl-plan-chip--${item.tone}`}>{item.label}</span>)}
        </div>
      )}

      {actions.notice && (
        <p className={`cl-plan-notice cl-plan-notice--${actions.notice.tone}`} role="status">
          {actions.notice.text}
          <button type="button" className="cl-link-button" onClick={actions.clearNotice} aria-label="Dismiss">✕</button>
        </p>
      )}

      {model.groups.map(group => (
        <div key={group.id} className="cl-verify-group">
          <h4 className="cl-verify-group-title">
            {group.title} <span className="cl-muted">{group.items.length}</span>
            {group.id === 'waiting' && (
              <button type="button" className="cl-link-button" aria-expanded={showWaiting} onClick={() => setShowWaiting(value => !value)}>
                {showWaiting ? 'Hide' : 'Show'}
              </button>
            )}
          </h4>
          {(group.id !== 'waiting' || showWaiting) && <ul className="cl-tracker-list">
            {group.items.map(item => (
              <VerificationItem
                key={item.actionId}
                item={item}
                access={model.access}
                revision={model.revision}
                minProofs={model.policy.minProofs}
                actions={actions}
              />
            ))}
          </ul>}
        </div>
      ))}

      <div className="cl-plan-footer">
        <span>Only verified work counts as mitigating its risk. Finished, unverified must-do work keeps release blocked.</span>
        <button type="button" className="cl-link-button" onClick={() => onOpenEvidence?.()}>Verification record</button>
      </div>

    </section>

  );

}
