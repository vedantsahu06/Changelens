import React, { useState } from 'react';

import VerifyForm from './VerifyForm';

import ProofList from './ProofList';


/**
 * One planned action: its verification state with the reasons and the
 * automatic checks behind it, the proof, and what the user can do now.
 */
export default function VerificationItem({ item, access, revision, minProofs, actions }) {

  const [expanded, setExpanded] = useState(item.needsReassessment);

  const [mode, setMode] = useState(null);

  const [reason, setReason] = useState('');

  const isBusy = actions.busy?.actionId === item.actionId;

  const anyBusy = Boolean(actions.busy);


  return (

    <li className="cl-tracker-item">

      <button type="button" className="cl-tracker-row" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>

        <span className={`cl-status-dot cl-status-dot--${item.tone}`} aria-hidden="true" />

        <span className="cl-tracker-main">

          <span className="cl-tracker-title">
            <strong>{item.order}. {item.title}</strong>
            {item.mustDo && <span className="cl-severity-pill cl-severity-high">Must do</span>}
            {item.current?.selfVerified && item.state === 'verified' && <span className="cl-severity-pill">Self-verified</span>}
          </span>

          <span className="cl-tracker-meta">
            <span className={`cl-tone-${item.tone}`}>{item.stateLabel}</span>
            {item.work && <span> · {item.work.issueKey}{item.work.jiraStatus ? ` (${item.work.jiraStatus})` : ''}</span>}
            {item.verifiedLine && <span> · {item.verifiedLine}</span>}
          </span>

        </span>

        <span className="cl-finding-chevron" aria-hidden="true">{expanded ? '⌄' : '›'}</span>

      </button>


      {expanded && (

        <div className="cl-tracker-details">

          {item.reasons.map(text => <p key={text} className="cl-tracker-text">{text}</p>)}

          <p className="cl-tracker-text"><span className="cl-field-label">Done when</span> {item.completionCriteria || 'Not set'}</p>

          {item.checks.length > 0 && (
            <ul className="cl-check-list" aria-label="Automatic checks">
              {item.checks.map(check => (
                <li key={check.id} className={`cl-check cl-check--${check.passed === true ? 'pass' : check.passed === false ? 'fail' : 'unknown'}`}>
                  <span aria-hidden="true">{check.passed === true ? '✓' : check.passed === false ? '✕' : '–'}</span>
                  <span>{check.label}{check.detail ? <span className="cl-muted"> · {check.detail}</span> : null}</span>
                </li>
              ))}
            </ul>
          )}

          {item.current && (
            <div className={`cl-verify-record ${item.current.outcome === 'failed' ? 'cl-verify-record--failed' : ''}`}>
              <span className="cl-field-label">{item.current.outcome === 'verified' ? 'Verification' : 'Failed verification'}</span>
              <span>{item.verifiedLine}</span>
              {item.current.failureReason && <span>Reason: {item.current.failureReason}</span>}
              {item.current.note && <span className="cl-muted">“{item.current.note}”</span>}
              <ProofList proofs={item.current.proofs} onOpen={actions.openProof} />
            </div>
          )}

          {item.needsReassessment && (
            <p className="cl-tracker-text cl-muted">The follow-up options are on this action in the Mitigation plan card.</p>
          )}


          {mode === 'verify' ? (

            <VerifyForm
              item={item}
              revision={revision}
              minProofs={minProofs}
              busy={isBusy}
              onCheckProof={actions.checkProof}
              onCancel={() => setMode(null)}
              onSubmit={async payload => {
                const response = await actions.run('verify', payload, { actionId: item.actionId });
                if (response?.success) setMode(null);
              }}
            />

          ) : mode === 'revoke' ? (

            <div className="cl-field cl-field--wide">
              <span className="cl-field-label">Why withdraw this verification? It stays in the record.</span>
              <input type="text" className="cl-input" maxLength={1000} aria-label="Reason for withdrawing this verification" value={reason} onChange={event => setReason(event.target.value)} />
              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-secondary-button cl-secondary-button--danger"
                  disabled={anyBusy || reason.trim().length < 3}
                  onClick={async () => {
                    const response = await actions.run('revoke', { actionId: item.actionId, reason, revision }, { actionId: item.actionId });
                    if (response?.success) { setMode(null); setReason(''); }
                  }}
                >
                  Withdraw verification
                </button>
                <button type="button" className="cl-link-button" onClick={() => setMode(null)}>Cancel</button>
              </div>
            </div>

          ) : (

            <div className="cl-inline-actions">

              {item.canVerify && access.canVerify && (
                <button type="button" className={item.state === 'failed' ? 'cl-secondary-button' : 'cl-primary-button'} disabled={anyBusy} onClick={() => setMode('verify')}>
                  {item.state === 'ready' ? 'Record verification' : 'Verify again'}
                </button>
              )}

              {item.canVerify && !access.canVerify && (
                <span className="cl-plan-note">You need permission to edit this issue to record verification.</span>
              )}

              {item.work?.visible && (
                <button type="button" className="cl-secondary-button" onClick={() => actions.openIssue(item.work.issueKey)}>
                  Open {item.work.issueKey}
                </button>
              )}

              {item.canRevoke && access.canVerify && (
                <button type="button" className="cl-link-button" disabled={anyBusy} onClick={() => setMode('revoke')}>
                  Withdraw {item.current?.outcome === 'failed' ? 'failed result' : 'verification'}
                </button>
              )}

            </div>

          )}


          {item.history.length > 1 && (
            <details className="cl-verify-history">
              <summary>Earlier results ({item.history.length})</summary>
              <ul>
                {item.history.map(entry => (
                  <li key={`${entry.at}-${entry.outcome}`}>
                    {new Date(entry.at).toLocaleDateString()}: {entry.outcome === 'verified' ? 'verified' : 'failed'} on {entry.workKey}
                    {entry.by ? ` by ${entry.by}` : ''}
                    {entry.revokedAt ? ` · withdrawn${entry.revokeReason ? `: ${entry.revokeReason}` : ''}` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}

        </div>

      )}

    </li>

  );

}
