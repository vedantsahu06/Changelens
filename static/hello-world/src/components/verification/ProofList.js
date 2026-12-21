import React from 'react';


/**
 * Proof of a verification, as the current user may see it. Proof they
 * cannot open is shown only as such, without its name.
 */
export default function ProofList({ proofs, onOpen }) {

  if (!proofs?.length) return null;

  return (

    <ul className="cl-proof-list">

      {proofs.map((proof, index) => (

        <li key={`${proof.kind}:${proof.ref || index}`} className={proof.hidden || proof.deleted ? 'cl-proof--muted' : ''}>

          <span className="cl-proof-kind">{proof.kindLabel}</span>

          {proof.hidden || proof.deleted ? (
            <span>{proof.deleted ? `${proof.title || 'File'} (removed since verification)` : 'A proof you cannot open'}</span>
          ) : (
            <button type="button" className="cl-link-button cl-proof-open" onClick={() => onOpen?.(proof)}>
              {proof.kind === 'jira' ? `${proof.ref} · ${proof.title}` : proof.title}
            </button>
          )}

          {proof.detail && !proof.hidden && <span className="cl-muted"> · {proof.detail}</span>}

          {proof.external && <span className="cl-muted"> · not checked by ChangeLens</span>}

        </li>

      ))}

    </ul>

  );

}
