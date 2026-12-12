import React, { useState, useMemo } from 'react';

import PlanReview from './PlanReview';

import TrackerItem from './TrackerItem';

import {
  useMitigationActions
} from '../../hooks/useMitigationActions';

import {
  selectMitigationTracker
} from '../../utils/mitigationSelectors';

import '../../styles/mitigation.css';


const COLLAPSED_ITEMS = 5;


/**
 * Overview card for S1 — Mitigation Management.
 *
 * Before approval: the proposed plan (from M4) with a review form to keep
 * or drop actions and set owners, due dates and definitions of done.
 * After approval: the action tracker with progress, what needs attention,
 * Jira work per action (create, link, open, stop tracking), actions M4
 * proposed since approval, and the approval itself.
 *
 * All writes are explicit button presses. After each change the analysis
 * is reloaded, so this card, the mitigation plan and the release verdict
 * stay consistent.
 */
export default function MitigationPlanCard({
  mitigation,
  remediation,
  onChanged,
  onOpenEvidence
}) {

  const model = useMemo(
    () => selectMitigationTracker(mitigation, remediation),
    [mitigation, remediation]
  );

  const actions = useMitigationActions(onChanged);

  const [reviewing, setReviewing] = useState(false);

  const [showAll, setShowAll] = useState(false);

  const [addSelection, setAddSelection] = useState(null);

  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const reloading = Boolean(mitigation?.reloading);


  if (model.status === 'loading' || model.status === 'unavailable' || model.status === 'nothing-to-plan') {

    return (
      <section className="cl-plan" aria-label="Mitigation plan">
        <div className="cl-plan-heading">
          <h3 className="cl-section-heading">Mitigation plan</h3>
        </div>
        <p className="cl-empty-text" role="status">{model.message}</p>
      </section>
    );

  }


  const notice = actions.notice && (
    <p className={`cl-plan-notice cl-plan-notice--${actions.notice.tone}`} role="status">
      {actions.notice.text}
      <button type="button" className="cl-link-button" onClick={actions.clearNotice} aria-label="Dismiss">✕</button>
    </p>
  );


  if (model.status === 'not-approved') {

    return (

      <section className="cl-plan" aria-label="Mitigation plan">

        <div className="cl-plan-heading">
          <h3 className="cl-section-heading">Mitigation plan</h3>
          <span className="cl-plan-stage cl-plan-stage--neutral">Not approved</span>
        </div>

        <p className="cl-plan-headline">{model.message}</p>

        {notice}

        {!reviewing && (

          <div className="cl-plan-toolbar">

            <button
              type="button"
              className="cl-primary-button"
              disabled={!model.access.canApprove || reloading}
              onClick={() => setReviewing(true)}
            >
              Review and approve plan
            </button>

            {!model.access.canApprove && (
              <span className="cl-plan-note">
                {model.access.checked
                  ? 'You need permission to edit this issue to approve its plan.'
                  : 'Your Jira permissions could not be checked.'}
              </span>
            )}

          </div>

        )}

        {reviewing && (

          <PlanReview
            actions={model.actions}
            planId={model.planId}
            busy={actions.busy}
            onSearchOwners={actions.searchOwners}
            onCancel={() => setReviewing(false)}
            onApprove={async payload => {
              const response = await actions.run('approve', { ...payload, snapshotId: model.snapshotId }, { success: 'Plan approved. Create Jira work for the planned actions when you are ready.' });
              if (response?.success || response?.error?.code === 'PLAN_EXISTS') setReviewing(false);
            }}
          />

        )}

      </section>

    );

  }


  // Approved plan

  const visibleItems = showAll ? model.items : model.items.slice(0, COLLAPSED_ITEMS);

  const untracked = model.untrackedActionIds.length;


  return (

    <section className="cl-plan" aria-label="Mitigation plan" aria-busy={reloading}>

      <div className="cl-plan-heading">
        <h3 className="cl-section-heading">Mitigation plan</h3>
        <span className={`cl-plan-stage cl-plan-stage--${model.stageTone}`}>{model.stageLabel}</span>
      </div>


      <div className="cl-release-score-row">
        <div className="cl-release-score">
          <strong>{model.progressDone}/{model.progressTotal}</strong>
          <span>done</span>
        </div>
        <div
          className="cl-release-bar"
          role="progressbar"
          aria-valuenow={model.progressPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Planned actions done"
        >
          <span
            className={`cl-release-bar-fill cl-release-bar-fill--${model.stage === 'awaiting-verification' || model.stage === 'verified' ? 'success' : 'warning'}`}
            style={{ width: `${model.progressPercent}%` }}
          />
        </div>
      </div>

      <p className="cl-plan-headline">{model.headline}</p>

      {model.chips.length > 0 && (
        <div className="cl-plan-chips">
          {model.chips.map(item => (
            <span key={item.id} className={`cl-plan-chip cl-plan-chip--${item.tone}`}>{item.label}</span>
          ))}
        </div>
      )}

      {notice}


      {untracked > 0 && model.access.canCreate && (

        <div className="cl-plan-toolbar">
          <button
            type="button"
            className="cl-primary-button"
            disabled={Boolean(actions.busy) || reloading}
            onClick={() => actions.run('create-work', { actionIds: model.untrackedActionIds, revision: model.revision })}
          >
            {actions.busy?.operation === 'create-work' && !actions.busy.actionId
              ? 'Creating Jira work…'
              : `Create Jira work for ${untracked} action${untracked === 1 ? '' : 's'}`}
          </button>
          <span className="cl-plan-note">Subtasks of this issue, with owner, due date and done criteria. Never duplicated.</span>
        </div>

      )}

      {untracked > 0 && !model.access.canCreate && (
        <p className="cl-plan-note">
          You need permission to edit this issue and create issues in its project to create the Jira work.
        </p>
      )}


      {model.newActions.length > 0 && (

        <div className="cl-plan-drift" role="note">

          <strong>
            {model.newActions.length} new action{model.newActions.length === 1 ? '' : 's'} proposed since approval
          </strong>

          {addSelection === null ? (

            <>
              <span>{model.newActions.map(action => action.title).join(' · ')}</span>
              {model.access.canApprove && (
                <button type="button" className="cl-link-button" onClick={() => setAddSelection(model.newActions.map(action => action.actionId))}>
                  Review and add
                </button>
              )}
            </>

          ) : (

            <>
              {model.newActions.map(action => (
                <label key={action.actionId} className="cl-checkbox-row">
                  <input
                    type="checkbox"
                    checked={addSelection.includes(action.actionId)}
                    onChange={event => setAddSelection(current => event.target.checked
                      ? [...current, action.actionId]
                      : current.filter(id => id !== action.actionId))}
                  />
                  {action.title}{action.mustDo ? ' (must do before release)' : ''}
                </label>
              ))}
              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-secondary-button"
                  disabled={Boolean(actions.busy) || addSelection.length === 0}
                  onClick={async () => {
                    const response = await actions.run('add-actions', { actionIds: addSelection, revision: model.revision, snapshotId: model.snapshotId }, { success: 'Actions added to the plan.' });
                    if (response?.success) setAddSelection(null);
                  }}
                >
                  Add {addSelection.length} to the plan
                </button>
                <button type="button" className="cl-link-button" onClick={() => setAddSelection(null)}>Cancel</button>
              </div>
            </>

          )}

        </div>

      )}


      <ul className="cl-tracker-list">
        {visibleItems.map(item => (
          <TrackerItem
            key={item.actionId}
            item={item}
            access={model.access}
            busy={actions.busy}
            revision={model.revision}
            onRun={actions.run}
            onSearchOwners={actions.searchOwners}
            onOpenIssue={actions.openIssue}
          />
        ))}
      </ul>

      {model.items.length > COLLAPSED_ITEMS && (
        <button type="button" className="cl-text-button" onClick={() => setShowAll(value => !value)}>
          {showAll ? 'Show fewer actions' : `Show all ${model.items.length} actions`}
        </button>
      )}


      <div className="cl-plan-footer">

        <span>
          Approved {model.approvedAt ? new Date(model.approvedAt).toLocaleDateString() : ''}
          {model.partial ? ' · some inputs were incomplete' : ''}
        </span>

        <button type="button" className="cl-link-button" onClick={() => onOpenEvidence?.()}>
          Plan record and history
        </button>

        {model.access.canApprove && !confirmWithdraw && (
          <button type="button" className="cl-link-button" onClick={() => setConfirmWithdraw(true)}>
            Withdraw approval
          </button>
        )}

        {confirmWithdraw && (
          <span className="cl-inline-actions">
            <span>Withdraw the approval? Jira issues stay as they are.</span>
            <button
              type="button"
              className="cl-secondary-button cl-secondary-button--danger"
              disabled={Boolean(actions.busy)}
              onClick={async () => {
                await actions.run('withdraw', { revision: model.revision }, { success: 'Plan approval withdrawn. Its Jira issues were not changed.' });
                setConfirmWithdraw(false);
              }}
            >
              Withdraw
            </button>
            <button type="button" className="cl-link-button" onClick={() => setConfirmWithdraw(false)}>Keep</button>
          </span>
        )}

      </div>

    </section>

  );

}
