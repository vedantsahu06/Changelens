import React, { useEffect, useRef } from 'react';


/**
 * Inline confirmation step for consequential governance actions (creating
 * a Jira task, waiving, verifying evidence, recording a review).
 *
 * Rendered in place rather than as a modal so it works inside the Jira
 * issue panel iframe. Focus moves to the dialog when it opens and Escape
 * cancels it.
 */
export default function ConfirmDialog({
  title,
  description,
  confirmLabel = 'Confirm',
  tone = 'primary',
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children
}) {

  const ref = useRef(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  function onKeyDown(event) {
    if (event.key === 'Escape' && !busy) {
      event.stopPropagation();
      onCancel();
    }
  }

  return (

    <div
      ref={ref}
      className={`cl-gov-confirm cl-gov-confirm-${tone}`}
      role="alertdialog"
      aria-modal="false"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >

      <p className="cl-gov-confirm-title">{title}</p>

      {description && (
        <p className="cl-gov-confirm-description">{description}</p>
      )}

      {children}

      <div className="cl-gov-confirm-actions">

        <button
          type="button"
          className={tone === 'danger' ? 'cl-gov-button cl-gov-button-danger' : 'cl-primary-button'}
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>

        <button
          type="button"
          className="cl-evidence-toolbar-button"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </button>

      </div>

    </div>

  );

}
