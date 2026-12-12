import React, { useState } from 'react';

import ConfirmDialog from './ConfirmDialog';

import {
  EVIDENCE_TYPE_LABELS,
  SUBMITTABLE_TYPES,
  severityLabel
} from '../../../utils/governanceSelectors';


const MIN_WAIVER_REASON = 20;

// Select value for "remove the owner" (account IDs never contain spaces).
const REMOVE_OWNER = '__remove owner__';

const REFERENCE_HINTS = {
  'jira-issue': 'Issue key, for example QA-12',
  'confluence-page': 'Numeric Confluence page ID',
  'test-execution': 'https:// link to the test run, or its run ID',
  other: 'https:// link or a short reference'
};


/**
 * Action controls for one obligation. Only actions the backend reports as
 * available for this user are shown; the backend enforces the same rules
 * again for every request.
 *
 * `run(operation, payload)` calls the resolver and resolves to its
 * response; the parent refreshes the details from it.
 */
export default function ObligationActions({
  obligation,
  issueKey,
  people,
  viewerAccountId,
  busy,
  run
}) {

  const actions = obligation.availableActions || {};

  // Which form or confirmation is open.
  const [open, setOpen] = useState(null);

  const [form, setForm] = useState({});

  const isBusy = Boolean(busy);

  const close = () => {
    setOpen(null);
    setForm({});
  };

  const field = name => event => setForm(current => ({ ...current, [name]: event.target.value }));

  async function submit(operation, payload) {
    const response = await run(operation, { obligationId: obligation.id, ...payload });
    if (response?.success) close();
  }


  // Evidence types this obligation accepts that people can submit.
  const acceptedTypes = [...new Set(
    (obligation.requiredEvidence || []).flatMap(item => item.acceptedTypes || [])
  )].filter(type => SUBMITTABLE_TYPES.includes(type));

  const pendingEvidence = (obligation.evidence || []).filter(item =>
    item.verificationStatus === 'SUBMITTED' && !item.restricted
  );

  const ownerCandidates = [
    ...(viewerAccountId ? [{ accountId: viewerAccountId, displayName: 'Me' }] : []),
    ...(people || []).filter(person => person.accountId !== viewerAccountId)
  ];

  const anyAction = Object.values(actions).some(Boolean);

  if (!anyAction) {
    return (
      <p className="cl-gov-muted">
        {obligation.status === 'VERIFIED' || obligation.status === 'WAIVED'
          ? 'This obligation is closed.'
          : 'You can view this obligation but do not have permission to change it.'}
      </p>
    );
  }


  return (

    <div className="cl-gov-actions">

      <div className="cl-gov-action-buttons" role="group" aria-label="Obligation actions">

        {actions.start && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => submit('updateGovernanceStatus', { status: 'IN_PROGRESS' })}>
            Start work
          </button>
        )}

        {actions.requestVerification && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => submit('updateGovernanceStatus', { status: 'PENDING_VERIFICATION' })}>
            Request verification
          </button>
        )}

        {actions.reset && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => submit('updateGovernanceStatus', { status: 'REQUIRED' })}>
            Move back to required
          </button>
        )}

        {actions.block && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('block')}>
            Mark blocked
          </button>
        )}

        {actions.assignOwner && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('owner')}>
            Assign owner
          </button>
        )}

        {actions.submitEvidence && acceptedTypes.length > 0 && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => { setOpen('evidence'); setForm({ type: acceptedTypes[0] }); }}>
            Add evidence
          </button>
        )}

        {actions.recordReview && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('review')}>
            Record review
          </button>
        )}

        {actions.acknowledgeRisk && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('acknowledge')}>
            Acknowledge risk
          </button>
        )}

        {actions.createMitigationTask && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('task')}>
            Create Jira task
          </button>
        )}

        {actions.retryTaskLink && (
          <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
            onClick={() => setOpen('task')}>
            Retry task link
          </button>
        )}

        {actions.waive && (
          <button type="button" className="cl-evidence-toolbar-button cl-gov-button-subtle-danger" disabled={isBusy}
            onClick={() => setOpen('waive')}>
            Waive
          </button>
        )}

      </div>


      {/* Evidence awaiting verification */}

      {actions.verifyEvidence && pendingEvidence.length > 0 && !open && (
        <div className="cl-gov-verify-list">
          {pendingEvidence.map(item => (
            <div key={item.id} className="cl-gov-verify-row">
              <span>{EVIDENCE_TYPE_LABELS[item.type] || item.type}: {item.description}</span>
              <button type="button" className="cl-evidence-toolbar-button" disabled={isBusy}
                onClick={() => { setOpen('verify'); setForm({ evidenceId: item.id, decision: 'accept' }); }}>
                Review evidence
              </button>
            </div>
          ))}
        </div>
      )}


      {open === 'block' && (
        <ConfirmDialog
          title="Mark this obligation as blocked"
          confirmLabel="Mark blocked"
          busy={isBusy}
          confirmDisabled={!form.reason?.trim()}
          onConfirm={() => submit('updateGovernanceStatus', { status: 'BLOCKED', reason: form.reason })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            What is blocking it?
            <textarea className="cl-gov-input" rows={2} maxLength={1000}
              value={form.reason || ''} onChange={field('reason')} />
          </label>
        </ConfirmDialog>
      )}


      {open === 'owner' && (
        <ConfirmDialog
          title="Assign an owner"
          description="Owners can be people involved in this change or you."
          confirmLabel="Assign"
          busy={isBusy}
          confirmDisabled={!form.owner}
          onConfirm={() => submit('assignGovernanceOwner', {
            accountId: form.owner === REMOVE_OWNER ? null : form.owner
          })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            Owner
            <select className="cl-gov-input" value={form.owner || ''} onChange={field('owner')}>
              <option value="" disabled>Choose a person…</option>
              {ownerCandidates.map(person => (
                <option key={person.accountId} value={person.accountId}>
                  {person.displayName || 'Unnamed person'}
                  {person.roles?.length ? ` — ${person.roles.join(', ').replaceAll('-', ' ')}` : ''}
                </option>
              ))}
              {obligation.owner?.accountId && (
                <option value={REMOVE_OWNER}>No owner (remove the current owner)</option>
              )}
            </select>
          </label>
        </ConfirmDialog>
      )}


      {open === 'evidence' && (
        <ConfirmDialog
          title="Add evidence"
          description="Only a reference is stored. Evidence must be verified by someone else before it counts."
          confirmLabel="Submit evidence"
          busy={isBusy}
          confirmDisabled={!form.reference?.trim() || !form.description?.trim()}
          onConfirm={() => submit('submitGovernanceEvidence', {
            type: form.type,
            reference: form.reference,
            description: form.description
          })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            Type
            <select className="cl-gov-input" value={form.type} onChange={field('type')}>
              {acceptedTypes.map(type => (
                <option key={type} value={type}>{EVIDENCE_TYPE_LABELS[type] || type}</option>
              ))}
            </select>
          </label>
          <label className="cl-gov-label">
            Reference
            <input className="cl-gov-input" type="text" maxLength={500}
              placeholder={REFERENCE_HINTS[form.type] || ''}
              value={form.reference || ''} onChange={field('reference')} />
          </label>
          <label className="cl-gov-label">
            What does it show?
            <textarea className="cl-gov-input" rows={2} maxLength={1000}
              value={form.description || ''} onChange={field('description')} />
          </label>
        </ConfirmDialog>
      )}


      {open === 'verify' && (
        <ConfirmDialog
          title="Review submitted evidence"
          description="Accepting confirms the evidence satisfies this obligation. ChangeLens re-checks Jira and Confluence sources as you."
          confirmLabel={form.decision === 'reject' ? 'Reject evidence' : 'Accept evidence'}
          tone={form.decision === 'reject' ? 'danger' : 'primary'}
          busy={isBusy}
          confirmDisabled={form.decision === 'reject' && !form.note?.trim()}
          onConfirm={() => submit('verifyGovernanceEvidence', {
            evidenceId: form.evidenceId,
            decision: form.decision,
            note: form.note,
            confirm: true
          })}
          onCancel={close}
        >
          <div className="cl-gov-radio-group" role="radiogroup" aria-label="Decision">
            {['accept', 'reject'].map(decision => (
              <label key={decision} className="cl-gov-radio">
                <input type="radio" name="decision" value={decision}
                  checked={form.decision === decision} onChange={field('decision')} />
                {decision === 'accept' ? 'Accept' : 'Reject'}
              </label>
            ))}
          </div>
          <label className="cl-gov-label">
            {form.decision === 'reject' ? 'Why is it rejected? (required)' : 'Note (optional)'}
            <textarea className="cl-gov-input" rows={2} maxLength={1000}
              value={form.note || ''} onChange={field('note')} />
          </label>
        </ConfirmDialog>
      )}


      {open === 'review' && (
        <ConfirmDialog
          title="Record your review"
          description="Your review is recorded as verified evidence for this obligation, under your name."
          confirmLabel="Record review"
          busy={isBusy}
          confirmDisabled={!form.reason?.trim()}
          onConfirm={() => submit('acknowledgeGovernanceFinding', {
            type: 'REVIEW_COMPLETED',
            reason: form.reason
          })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            Review summary
            <textarea className="cl-gov-input" rows={2} maxLength={1000}
              value={form.reason || ''} onChange={field('reason')} />
          </label>
        </ConfirmDialog>
      )}


      {open === 'acknowledge' && (
        <ConfirmDialog
          title="Acknowledge this risk"
          description="This records that you are aware of the risk. It does not resolve the obligation."
          confirmLabel="Acknowledge"
          busy={isBusy}
          confirmDisabled={!form.reason?.trim()}
          onConfirm={() => submit('acknowledgeGovernanceFinding', {
            type: 'RISK_ACKNOWLEDGED',
            reason: form.reason
          })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            Note
            <textarea className="cl-gov-input" rows={2} maxLength={1000}
              value={form.reason || ''} onChange={field('reason')} />
          </label>
        </ConfirmDialog>
      )}


      {open === 'task' && (
        <ConfirmDialog
          title={actions.retryTaskLink ? 'Link the mitigation task again' : 'Create a Jira task'}
          description={
            actions.retryTaskLink
              ? `ChangeLens will try again to link ${obligation.mitigationTask?.issueKey} to ${issueKey}.`
              : `ChangeLens will create a task in this project, linked to ${issueKey}, using your Jira permissions. ` +
                'Completing the task does not verify this obligation: evidence is still required.'
          }
          confirmLabel={actions.retryTaskLink ? 'Retry link' : 'Create task'}
          busy={isBusy}
          onConfirm={() => submit('createMitigationTask', { confirm: true })}
          onCancel={close}
        />
      )}


      {open === 'waive' && (
        <ConfirmDialog
          title={`Waive this ${severityLabel(obligation.severity).toLowerCase()} obligation`}
          description="A waiver accepts the risk without evidence. It is recorded with your name and reason, and is never shown as verified."
          confirmLabel="Waive obligation"
          tone="danger"
          busy={isBusy}
          confirmDisabled={(form.reason || '').trim().length < MIN_WAIVER_REASON}
          onConfirm={() => submit('waiveGovernanceObligation', { reason: form.reason, confirm: true })}
          onCancel={close}
        >
          <label className="cl-gov-label">
            Reason (at least {MIN_WAIVER_REASON} characters)
            <textarea className="cl-gov-input" rows={3} maxLength={1000}
              value={form.reason || ''} onChange={field('reason')} />
          </label>
        </ConfirmDialog>
      )}

    </div>

  );

}
