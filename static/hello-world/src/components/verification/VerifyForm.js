import React, { useState } from 'react';

import {
  PROOF_KINDS,
  emptyDraft,
  validateDraft,
  draftPayload
} from '../../utils/verificationSelectors';


function formatSize(bytes) {

  if (!Number.isFinite(bytes)) return '';

  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

}


/**
 * Records the outcome of one finished action: passed (with proof and an
 * explicit confirmation of the definition of done) or failed (with what
 * did not meet it). Proof is checked on the server before it is accepted.
 */
export default function VerifyForm({ item, revision, minProofs, busy, onSubmit, onCheckProof, onCancel }) {

  const [draft, setDraft] = useState(emptyDraft);

  const [kind, setKind] = useState('jira');

  const [ref, setRef] = useState('');

  const [checking, setChecking] = useState(false);

  const [proofError, setProofError] = useState(null);

  const errors = validateDraft(draft, { minProofs });

  const set = changes => setDraft(current => ({ ...current, ...changes }));

  const placeholder = PROOF_KINDS.find(entry => entry.id === kind)?.placeholder || '';


  async function addProof() {

    const value = ref.trim();

    if (!value || checking) return;

    setChecking(true);

    setProofError(null);

    const response = await onCheckProof(item.actionId, { kind, ref: value });

    setChecking(false);

    if (!response?.success) {
      setProofError(response?.error?.message || 'That proof could not be checked.');
      return;
    }

    const proof = response.proof;

    if (proof.kind === 'attachment') {
      set({ attachmentIds: [...new Set([...draft.attachmentIds, proof.ref])] });
    } else if (!draft.proofs.some(entry => entry.kind === proof.kind && entry.ref === proof.ref)) {
      set({ proofs: [...draft.proofs, proof] });
    }

    setRef('');

  }


  return (

    <div className="cl-verify-form" role="group" aria-label={`Verify ${item.title}`}>

      <fieldset className="cl-verify-outcome">
        <legend className="cl-field-label">Outcome</legend>
        <label className={`cl-verify-choice ${draft.outcome === 'verified' ? 'cl-verify-choice--active' : ''}`}>
          <input type="radio" name={`outcome-${item.actionId}`} checked={draft.outcome === 'verified'} onChange={() => set({ outcome: 'verified' })} />
          Passed: it meets the definition of done
        </label>
        <label className={`cl-verify-choice cl-verify-choice--fail ${draft.outcome === 'failed' ? 'cl-verify-choice--active' : ''}`}>
          <input type="radio" name={`outcome-${item.actionId}`} checked={draft.outcome === 'failed'} onChange={() => set({ outcome: 'failed' })} />
          Failed: it does not
        </label>
      </fieldset>


      {draft.outcome === 'verified' && (
        <label className="cl-checkbox-row cl-verify-confirm">
          <input type="checkbox" checked={draft.criteriaConfirmed} onChange={event => set({ criteriaConfirmed: event.target.checked })} />
          <span>I checked the outcome: <em>{item.completionCriteria || 'the definition of done'}</em></span>
        </label>
      )}

      {draft.outcome === 'failed' && (
        <label className="cl-field cl-field--wide">
          <span className="cl-field-label">What did not meet the definition of done?</span>
          <textarea className="cl-input" rows={2} maxLength={1000} value={draft.failureReason} onChange={event => set({ failureReason: event.target.value })} />
        </label>
      )}


      <div className="cl-field cl-field--wide">

        <span className="cl-field-label">
          Proof {draft.outcome === 'verified' ? '(required)' : '(optional)'}
          {item.expectedEvidence ? ` · expected: ${item.expectedEvidence}` : ''}
        </span>

        {item.attachments.length > 0 && (
          <div className="cl-verify-files">
            <span className="cl-muted">Files on {item.work?.issueKey}</span>
            {item.attachments.map(file => (
              <label key={file.id} className="cl-checkbox-row">
                <input
                  type="checkbox"
                  checked={draft.attachmentIds.includes(file.id)}
                  onChange={event => set({
                    attachmentIds: event.target.checked
                      ? [...draft.attachmentIds, file.id]
                      : draft.attachmentIds.filter(id => id !== file.id)
                  })}
                />
                <span>{file.filename}<span className="cl-muted"> {formatSize(file.size)}{file.author ? ` · ${file.author}` : ''}</span></span>
              </label>
            ))}
          </div>
        )}

        {draft.proofs.length > 0 && (
          <ul className="cl-proof-list">
            {draft.proofs.map(proof => (
              <li key={`${proof.kind}:${proof.ref}`}>
                <span className="cl-proof-kind">{PROOF_KINDS.find(entry => entry.id === proof.kind)?.label || proof.kind}</span>
                <span>{proof.title || proof.ref}</span>
                {proof.kind === 'link' && <span className="cl-muted"> · not checked by ChangeLens</span>}
                <button type="button" className="cl-link-button" aria-label="Remove proof" onClick={() => set({ proofs: draft.proofs.filter(entry => entry !== proof) })}>Remove</button>
              </li>
            ))}
          </ul>
        )}

        <div className="cl-inline-actions cl-proof-add">
          <select className="cl-input cl-input--short" aria-label="Proof type" value={kind} onChange={event => setKind(event.target.value)}>
            {PROOF_KINDS.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          <input
            type="text"
            className="cl-input"
            aria-label="Proof reference"
            placeholder={placeholder}
            value={ref}
            onChange={event => setRef(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addProof(); } }}
          />
          <button type="button" className="cl-secondary-button" disabled={!ref.trim() || checking} onClick={addProof}>
            {checking ? 'Checking…' : 'Add'}
          </button>
        </div>

        {proofError && <p className="cl-form-error" role="alert">{proofError}</p>}

      </div>


      <label className="cl-field cl-field--wide">
        <span className="cl-field-label">Note (optional)</span>
        <textarea className="cl-input" rows={2} maxLength={2000} value={draft.note} onChange={event => set({ note: event.target.value })} />
      </label>


      {errors.length > 0 && <p className="cl-muted cl-verify-hint">{errors[0]}</p>}

      <div className="cl-inline-actions">
        <button
          type="button"
          className={draft.outcome === 'verified' ? 'cl-primary-button' : 'cl-secondary-button cl-secondary-button--danger'}
          disabled={errors.length > 0 || Boolean(busy)}
          onClick={() => onSubmit(draftPayload(draft, item, revision))}
        >
          {busy ? 'Recording…' : draft.outcome === 'verified' ? 'Record as verified' : 'Record as failed'}
        </button>
        <button type="button" className="cl-link-button" onClick={onCancel}>Cancel</button>
      </div>

    </div>

  );

}
