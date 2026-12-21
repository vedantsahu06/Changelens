import React, { useState } from 'react';

import OwnerPicker from './OwnerPicker';


/**
 * One action of the approved plan: its status, owner, due date and Jira
 * work, with the changes the user may make. Once the action is tracked in
 * Jira, Jira is the source of truth for its owner and due date, so they
 * are changed there rather than here.
 */
export default function TrackerItem({
  item,
  access,
  busy,
  revision,
  onRun,
  onSearchOwners,
  onOpenIssue
}) {

  const [expanded, setExpanded] = useState(false);

  const [criteria, setCriteria] = useState(item.completionCriteria || '');

  const [dropReason, setDropReason] = useState('');

  const [linkKey, setLinkKey] = useState('');

  const [mode, setMode] = useState(null);

  const canEdit = Boolean(access?.canApprove);

  const isBusy = busy?.actionId === item.actionId;

  const anyBusy = Boolean(busy);

  const tracked = Boolean(item.work);

  const dropped = item.decision === 'dropped';


  function update(changes, success) {

    return onRun('update-item', { actionId: item.actionId, changes, revision }, { actionId: item.actionId, success });

  }


  return (

    <li className={`cl-tracker-item ${dropped ? 'cl-tracker-item--dropped' : ''}`}>

      <button
        type="button"
        className="cl-tracker-row"
        aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}
      >

        <span className={`cl-status-dot cl-status-dot--${item.statusTone}`} aria-hidden="true" />

        <span className="cl-tracker-main">

          <span className="cl-tracker-title">
            <strong>{item.order}. {item.title}</strong>
            {item.mustDo && !dropped && <span className="cl-severity-pill cl-severity-high">Must do</span>}
            {!item.stillProposed && <span className="cl-severity-pill">No longer needed</span>}
          </span>

          <span className="cl-tracker-meta">
            <span className={`cl-tone-${item.statusTone === 'muted' ? 'neutral' : item.statusTone}`}>{item.statusLabel}</span>
            {item.work && <span> · {item.work.issueKey}{item.work.jiraStatus ? ` (${item.work.jiraStatus})` : ''}</span>}
            {!dropped && <span> · {item.ownerName || 'No owner'}</span>}
            {item.dueDate && !dropped && (
              <span className={item.overdue ? 'cl-tone-danger' : ''}> · {item.overdue ? 'Overdue, due' : 'Due'} {item.dueDate}</span>
            )}
          </span>

        </span>

        <span className="cl-finding-chevron" aria-hidden="true">{expanded ? '⌄' : '›'}</span>

      </button>


      {expanded && (

        <div className="cl-tracker-details">

          {item.needsReassessment && (
            <div className="cl-plan-drift cl-plan-drift--danger" role="note">
              <strong>Reassess this action</strong>
              <span>{item.verification?.reason || 'Its verification did not pass.'}</span>
              {access?.canCreate && (
                <span className="cl-inline-actions">
                  <button
                    type="button"
                    className="cl-secondary-button"
                    disabled={anyBusy}
                    onClick={() => onRun('rework-item', { actionId: item.actionId, revision }, { actionId: item.actionId })}
                  >
                    {isBusy && busy.operation === 'rework-item' ? 'Creating…' : 'Create follow-up work'}
                  </button>
                  <span className="cl-plan-note">Or stop tracking {item.work?.issueKey} and drop the action to accept the risk.</span>
                </span>
              )}
            </div>
          )}

          <p className="cl-tracker-text"><span className="cl-field-label">Priority</span> {item.priorityLabel}</p>

          {item.riskTitles.length > 0 && (
            <p className="cl-tracker-text"><span className="cl-field-label">Mitigates</span> {item.riskTitles.join('; ')}</p>
          )}

          {dropped && (
            <p className="cl-tracker-text"><span className="cl-field-label">Dropped because</span> {item.dropReason}</p>
          )}

          {item.relatedWork?.length > 0 && (
            <p className="cl-tracker-text">
              <span className="cl-field-label">Existing Jira work</span>
              {item.relatedWork.map(work => `${work.key}${work.status ? ` (${work.status})` : ''}`).join(', ')}
              {canEdit && item.canCreate && (
                <button type="button" className="cl-link-button" onClick={() => { setLinkKey(item.relatedWork[0].key); setMode('link'); }}>
                  Track with {item.relatedWork[0].key} instead of new work
                </button>
              )}
            </p>
          )}

          {item.expectedEvidence && (
            <p className="cl-tracker-text"><span className="cl-field-label">Evidence</span> {item.expectedEvidence}</p>
          )}


          {/* Definition of done */}

          {canEdit && !dropped && mode === 'criteria' ? (

            <div className="cl-field cl-field--wide">
              <span className="cl-field-label">Done when</span>
              <textarea className="cl-input" rows={3} maxLength={1000} aria-label="Definition of done" value={criteria} onChange={event => setCriteria(event.target.value)} />
              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-secondary-button"
                  disabled={anyBusy || !criteria.trim()}
                  onClick={async () => {
                    const response = await update({ completionCriteria: criteria }, 'Definition of done updated.');
                    if (response?.success) setMode(null);
                  }}
                >
                  Save
                </button>
                <button type="button" className="cl-link-button" onClick={() => { setCriteria(item.completionCriteria || ''); setMode(null); }}>Cancel</button>
              </div>
            </div>

          ) : (

            <p className="cl-tracker-text">
              <span className="cl-field-label">Done when</span> {item.completionCriteria}
              {canEdit && !dropped && (
                <button type="button" className="cl-link-button" onClick={() => setMode('criteria')}>Edit</button>
              )}
            </p>

          )}


          {/* Owner and due date: here until the work is in Jira */}

          {!dropped && !tracked && canEdit && (

            <div className="cl-review-fields">

              <OwnerPicker
                value={item.owner}
                onChange={owner => update({ owner }, owner ? `Owner set to ${owner.displayName || 'the selected person'}.` : 'Owner removed.')}
                onSearch={onSearchOwners}
                disabled={anyBusy}
              />

              <label className="cl-field">
                <span className="cl-field-label">Due date</span>
                <input
                  type="date"
                  className="cl-input"
                  defaultValue={item.dueDate || ''}
                  disabled={anyBusy}
                  onBlur={event => {
                    const value = event.target.value || null;
                    if (value !== (item.dueDate || null)) update({ dueDate: value }, value ? `Due date set to ${value}.` : 'Due date removed.');
                  }}
                />
              </label>

            </div>

          )}

          {tracked && (
            <p className="cl-tracker-text cl-muted">
              {item.work.visible
                ? `Owner and due date are managed in Jira on ${item.work.issueKey}.`
                : `${item.work.issueKey} was deleted or you cannot see it, so it is not counted as done.`}
            </p>
          )}


          {/* Jira work */}

          <div className="cl-inline-actions">

            {tracked && item.work.visible && (
              <button type="button" className="cl-secondary-button" onClick={() => onOpenIssue(item.work.issueKey)}>
                Open {item.work.issueKey}
              </button>
            )}

            {item.canCreate && access?.canCreate && (
              <button
                type="button"
                className="cl-secondary-button"
                disabled={anyBusy}
                onClick={() => onRun('create-work', { actionIds: [item.actionId], revision }, { actionId: item.actionId })}
              >
                {isBusy && busy.operation === 'create-work' ? 'Creating…' : 'Create Jira work'}
              </button>
            )}

            {item.canCreate && canEdit && mode !== 'link' && (
              <button type="button" className="cl-link-button" onClick={() => setMode('link')}>Link existing issue</button>
            )}

            {tracked && canEdit && (
              <button
                type="button"
                className="cl-link-button"
                disabled={anyBusy}
                onClick={() => onRun('unlink-work', { actionId: item.actionId, revision }, { actionId: item.actionId, success: `${item.work.issueKey} is no longer tracked here. The issue itself was not changed.` })}
              >
                Stop tracking {item.work.issueKey}
              </button>
            )}

            {!dropped && !tracked && canEdit && mode !== 'drop' && (
              <button type="button" className="cl-link-button" onClick={() => setMode('drop')}>Drop action</button>
            )}

            {dropped && canEdit && (
              <button
                type="button"
                className="cl-link-button"
                disabled={anyBusy}
                onClick={() => update({ decision: 'planned' }, 'Action restored to the plan.')}
              >
                Restore action
              </button>
            )}

          </div>


          {mode === 'link' && (

            <div className="cl-inline-actions">
              <input
                type="text"
                className="cl-input cl-input--short"
                placeholder="PAY-123"
                aria-label="Existing Jira issue key"
                value={linkKey}
                onChange={event => setLinkKey(event.target.value.toUpperCase())}
              />
              <button
                type="button"
                className="cl-secondary-button"
                disabled={anyBusy || !linkKey.trim()}
                onClick={async () => {
                  const response = await onRun('link-work', { actionId: item.actionId, issueKey: linkKey.trim(), revision }, { actionId: item.actionId, success: `${linkKey.trim()} now tracks this action.` });
                  if (response?.success) { setMode(null); setLinkKey(''); }
                }}
              >
                Link
              </button>
              <button type="button" className="cl-link-button" onClick={() => setMode(null)}>Cancel</button>
            </div>

          )}

          {mode === 'drop' && (

            <div className="cl-field cl-field--wide">
              <span className="cl-field-label">
                Why will this not be done? Dropping records the decision; the risk stays open{item.mustDo ? ' and still blocks release' : ''}.
              </span>
              <input type="text" className="cl-input" maxLength={500} aria-label="Reason for dropping this action" value={dropReason} onChange={event => setDropReason(event.target.value)} />
              <div className="cl-inline-actions">
                <button
                  type="button"
                  className="cl-secondary-button cl-secondary-button--danger"
                  disabled={anyBusy || !dropReason.trim()}
                  onClick={async () => {
                    const response = await update({ decision: 'dropped', dropReason }, 'Action dropped. Its risk remains open.');
                    if (response?.success) { setMode(null); setDropReason(''); }
                  }}
                >
                  Drop action
                </button>
                <button type="button" className="cl-link-button" onClick={() => setMode(null)}>Cancel</button>
              </div>
            </div>

          )}

        </div>

      )}

    </li>

  );

}
