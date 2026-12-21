import React, { useState, useMemo } from 'react';

import OwnerPicker from './OwnerPicker';

import {
  initialReviewEdits,
  validateReview,
  reviewPayload
} from '../../utils/mitigationSelectors';


/**
 * Review and approval of the plan M4 proposed (the architecture's "human
 * approval of the mitigation plan" step).
 *
 * The engineer keeps or drops each action (a drop needs a reason), and
 * can set the owner, a due date and the definition of done. Approving
 * sends only these edits and the ID of the plan that was reviewed; the
 * backend recomputes the plan and refuses if it changed meanwhile.
 * Nothing is created in Jira at this step.
 */
export default function PlanReview({
  actions,
  planId,
  busy,
  onApprove,
  onCancel,
  onSearchOwners
}) {

  const [edits, setEdits] = useState(() => initialReviewEdits(actions));

  const [showErrors, setShowErrors] = useState(false);

  const [bulkDate, setBulkDate] = useState('');

  const validation = useMemo(() => validateReview(actions, edits), [actions, edits]);


  function update(actionId, changes) {

    setEdits(current => ({ ...current, [actionId]: { ...current[actionId], ...changes } }));

  }


  async function approve() {

    if (!validation.valid) {
      setShowErrors(true);
      return;
    }

    await onApprove({ expectedPlanId: planId, edits: reviewPayload(actions, edits) });

  }


  return (

    <div className="cl-plan-review">

      <p className="cl-plan-note">
        Keep the actions your team will do and drop the rest with a reason. Approving records the plan;
        Jira work is created only when you press Create in the next step.
      </p>

      <div className="cl-inline-actions cl-review-bulk">
        <label className="cl-field">
          <span className="cl-field-label">One due date for every action before release</span>
          <input type="date" className="cl-input" value={bulkDate} onChange={event => setBulkDate(event.target.value)} />
        </label>
        <button
          type="button"
          className="cl-secondary-button"
          disabled={!bulkDate}
          onClick={() => setEdits(current => Object.fromEntries(Object.entries(current).map(([id, edit]) => {
            const action = actions.find(entry => entry.id === id);
            return [id, action?.phase === 'before-release' ? { ...edit, dueDate: bulkDate } : edit];
          })))}
        >
          Apply
        </button>
      </div>

      <ol className="cl-review-list">

        {actions.map(action => {

          const edit = edits[action.id] || {};

          const included = edit.include !== false;

          const error = showErrors ? validation.errors[action.id] : null;

          return (

            <li key={action.id} className={`cl-review-item ${included ? '' : 'cl-review-item--dropped'}`}>

              <label className="cl-review-head">

                <input
                  type="checkbox"
                  checked={included}
                  onChange={event => update(action.id, { include: event.target.checked })}
                  aria-label={`Keep "${action.title}" in the plan`}
                />

                <span className="cl-review-title">
                  <strong>{action.title}</strong>
                  <span className={`cl-severity-pill ${action.mustDo ? 'cl-severity-high' : action.level === 'P2' ? 'cl-severity-medium' : ''}`}>
                    {action.priorityLabel}
                  </span>
                </span>

              </label>

              {action.why && <p className="cl-review-why">Why: {action.why}</p>}

              {included ? (

                <div className="cl-review-fields">

                  <OwnerPicker
                    value={edit.owner}
                    suggested={action.suggestedOwner}
                    onChange={owner => update(action.id, { owner })}
                    onSearch={onSearchOwners}
                  />

                  <label className="cl-field">
                    <span className="cl-field-label">Due date</span>
                    <input
                      type="date"
                      className="cl-input"
                      value={edit.dueDate || ''}
                      onChange={event => update(action.id, { dueDate: event.target.value })}
                    />
                  </label>

                  <label className="cl-field cl-field--wide">
                    <span className="cl-field-label">Done when</span>
                    <textarea
                      className="cl-input"
                      rows={2}
                      maxLength={1000}
                      value={edit.completionCriteria || ''}
                      onChange={event => update(action.id, { completionCriteria: event.target.value })}
                    />
                  </label>

                </div>

              ) : (

                <label className="cl-field cl-field--wide">
                  <span className="cl-field-label">
                    Why will this not be done?{action.mustDo ? ' The risk stays open and still blocks release.' : ''}
                  </span>
                  <input
                    type="text"
                    className="cl-input"
                    maxLength={500}
                    value={edit.dropReason || ''}
                    placeholder="For example: covered by the platform team's retry library"
                    onChange={event => update(action.id, { dropReason: event.target.value })}
                  />
                </label>

              )}

              {error && <p className="cl-field-error" role="alert">{error}</p>}

            </li>

          );

        })}

      </ol>

      {showErrors && validation.errors._plan && (
        <p className="cl-field-error" role="alert">{validation.errors._plan}</p>
      )}

      <div className="cl-plan-toolbar">

        <button
          type="button"
          className="cl-primary-button"
          disabled={Boolean(busy)}
          onClick={approve}
        >
          {busy?.operation === 'approve'
            ? 'Approving…'
            : `Approve plan (${validation.included} planned${validation.dropped ? `, ${validation.dropped} dropped` : ''})`}
        </button>

        <button type="button" className="cl-text-button" onClick={onCancel} disabled={Boolean(busy)}>
          Cancel
        </button>

      </div>

    </div>

  );

}
