import React, { useState } from 'react';

import {
  emptyRetentionDraft,
  validateRetentionDraft,
  retentionPayload,
  withdrawPayload,
  proofLine
} from '../../utils/knowledgeSelectors';


/**
 * One verified outcome of the approved plan with its retention state:
 * what was verified (with proof the current user can open), whether it has
 * been signed off for future changes, its retained lesson, and the actions
 * the user may take now (retain / withdraw).
 */
export default function KnowledgeItem({ item, access, revision, actions }) {

  const [expanded, setExpanded] = useState(false);

  const [mode, setMode] = useState(null);

  const [draft, setDraft] = useState(() => ({
    ...emptyRetentionDraft(),
    lesson: item.previousRetained?.lesson || ''
  }));

  const [errors, setErrors] = useState([]);

  const [reason, setReason] = useState('');

  const isBusy = actions.busy?.actionId === item.actionId;

  const anyBusy = Boolean(actions.busy);

  const hasProofs = (item.verification?.proofs || []).length > 0;


  async function submitRetain() {

    const problems = validateRetentionDraft(draft);

    setErrors(problems);

    if (problems.length > 0) return;

    const response = await actions.run(
      'retain',
      retentionPayload(draft, item, revision),
      { actionId: item.actionId }
    );

    if (response?.success) {
      setMode(null);
      setDraft(emptyRetentionDraft());
    }

  }


  async function submitWithdraw() {

    if (reason.trim().length < 3) return;

    const response = await actions.run(
      'withdraw',
      withdrawPayload(reason, item.actionId, revision),
      { actionId: item.actionId }
    );

    if (response?.success) {
      setMode(null);
      setReason('');
    }

  }


  return (

    <li className="cl-tracker-item">

      <button
        type="button"
        className="cl-tracker-row"
        aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}
      >
        <span className={`cl-status-dot cl-status-dot--${item.tone}`} aria-hidden="true" />

        <span className="cl-tracker-main">

          <span className="cl-tracker-title">
            <strong>{item.title}</strong>
            {item.mustDo && <span className="cl-severity-pill cl-severity-high">Must do</span>}
            {item.previousRetained && <span className="cl-severity-pill">Update retained</span>}
          </span>

          <span className="cl-tracker-meta">
            <span className={`cl-tone-${item.tone}`}>{item.stateLabel}</span>
            {item.work?.issueKey && <span> · {item.work.issueKey}</span>}
            {item.retainedLine && <span> · {item.retainedLine}</span>}
          </span>

        </span>

        <span className="cl-finding-chevron" aria-hidden="true">{expanded ? '⌄' : '›'}</span>

      </button>


      {expanded && (

        <div className="cl-tracker-details">

          <p className="cl-tracker-text">
            <span className="cl-field-label">Done when</span> {item.completionCriteria || 'Not set'}
          </p>

          {item.expectedEvidence && (
            <p className="cl-tracker-text">
              <span className="cl-field-label">Evidence expected</span> {item.expectedEvidence}
            </p>
          )}

          {item.verification && (
            <div className="cl-verify-record">
              <span className="cl-field-label">Verification</span>
              <span>{item.verifiedLine}{item.verification.selfVerified ? ' · verified by the assignee of the work' : ''}</span>
              {item.verification.note && <span className="cl-muted">“{item.verification.note}”</span>}
              {hasProofs && (
                <ul className="cl-proof-list">
                  {item.verification.proofs.map((proof, index) => (
                    <li key={`${proof.kind}-${proof.ref}-${index}`}>
                      <span className="cl-proof-kind">{proof.kindLabel || proof.kind}</span>
                      <span>{proofLine(proof)}</span>
                      {proof.url && (
                        <button type="button" className="cl-link-button cl-proof-open" onClick={() => actions.openProof(proof)}>
                          Open
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {item.updatedLine && (
            <p className="cl-tracker-text cl-muted">
              {item.updatedLine}. Review the current verification and retain it again to update the retained outcome.
            </p>
          )}

          {item.withdrawn && (
            <p className="cl-tracker-text cl-muted">
              Withdrawn {new Date(item.withdrawn.at).toLocaleDateString()}
              {item.withdrawn.by?.displayName ? ` by ${item.withdrawn.by.displayName}` : ''}
              {item.withdrawn.reason ? `: ${item.withdrawn.reason}` : ''}
            </p>
          )}

          {item.retained && (
            <div className="cl-knowledge-retained">
              <span className="cl-field-label">Retained for future changes</span>
              <span>{item.retainedLine}</span>
              {item.retained.signOff?.at && (
                <span className="cl-muted">
                  Signed off {new Date(item.retained.signOff.at).toLocaleString()}
                  {item.retained.signOff.by?.displayName ? ` by ${item.retained.signOff.by.displayName}` : ''}
                </span>
              )}
              {item.retained.lesson && (
                <span className="cl-knowledge-lesson">Lesson: {item.retained.lesson}</span>
              )}
            </div>
          )}

          {mode === 'retain' ? (

            <div className="cl-verify-form cl-knowledge-form">
              <label className="cl-field cl-field--wide">
                <span className="cl-field-label">Post-release lesson (optional)</span>
                <textarea
                  className="cl-input cl-textarea"
                  rows={3}
                  maxLength={2000}
                  value={draft.lesson}
                  onChange={event => setDraft(current => ({ ...current, lesson: event.target.value }))}
                  placeholder="What did this change teach the team? What worked, and what should a future change confirm before reusing it?"
                />
              </label>

              <label className="cl-verify-confirm">
                <input
                  type="checkbox"
                  checked={draft.signOff}
                  onChange={event => setDraft(current => ({ ...current, signOff: event.target.checked }))}
                />
                <span>
                  I reviewed this <em>verified outcome</em> and agree to retain it, with any lesson above, for future changes on this site. People who cannot open this issue will not see it.
                </span>
              </label>

              {errors.length > 0 && (
                <div className="cl-form-error" role="alert">
                  {errors.map(message => <p key={message}>{message}</p>)}
                </div>
              )}

              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-primary-button"
                  disabled={anyBusy}
                  onClick={submitRetain}
                >
                  {isBusy ? 'Saving…' : item.retained ? 'Retain outcome' : 'Sign off and retain'}
                </button>
                <button type="button" className="cl-link-button" onClick={() => { setMode(null); setErrors([]); }}>
                  Cancel
                </button>
              </div>
            </div>

          ) : mode === 'withdraw' ? (

            <div className="cl-field cl-field--wide">
              <span className="cl-field-label">Why withdraw this retained outcome? It stays in the record.</span>
              <input
                type="text"
                className="cl-input"
                maxLength={1000}
                aria-label="Reason for withdrawing this retained outcome"
                value={reason}
                onChange={event => setReason(event.target.value)}
              />
              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-secondary-button cl-secondary-button--danger"
                  disabled={anyBusy || reason.trim().length < 3}
                  onClick={submitWithdraw}
                >
                  Withdraw retained outcome
                </button>
                <button type="button" className="cl-link-button" onClick={() => setMode(null)}>Cancel</button>
              </div>
            </div>

          ) : (

            <div className="cl-inline-actions">

              {item.retentionState !== 'retained' && access.canRetain && (
                <button
                  type="button"
                  className="cl-primary-button"
                  disabled={anyBusy}
                  onClick={() => setMode('retain')}
                >
                  {item.previousRetained ? 'Retain current outcome' : 'Sign off and retain'}
                </button>
              )}

              {item.retentionState !== 'retained' && !access.canRetain && (
                <span className="cl-plan-note">You need permission to edit this issue to retain outcomes.</span>
              )}

              {item.retained && access.canRetain && (
                <button
                  type="button"
                  className="cl-link-button"
                  disabled={anyBusy}
                  onClick={() => setMode('withdraw')}
                >
                  Withdraw retained outcome
                </button>
              )}

              {item.work?.visible && (
                <button type="button" className="cl-secondary-button" onClick={() => actions.openIssue(item.work.issueKey)}>
                  Open {item.work.issueKey}
                </button>
              )}

            </div>

          )}

        </div>

      )}

    </li>

  );

}
