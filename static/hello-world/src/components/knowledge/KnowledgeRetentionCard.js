import React, { useMemo, useState } from 'react';

import KnowledgeItem from './KnowledgeItem';

import { useKnowledgeActions } from '../../hooks/useKnowledgeActions';

import {
  selectKnowledge,
  withdrawPayload
} from '../../utils/knowledgeSelectors';

import '../../styles/mitigation.css';

import '../../styles/verification.css';

import '../../styles/knowledge.css';


/**
 * Overview card for S3 — Knowledge Retention.
 *
 * Shows the outcome summary of this change: verified outcomes already
 * signed off for future changes, verified outcomes waiting for a person's
 * sign-off, retained outcomes whose verification changed, and retained
 * verified outcomes from earlier changes that relate to this one. Only
 * S2-verified outcomes can be retained.
 */
export default function KnowledgeRetentionCard({
  knowledge,
  mitigation,
  onChanged,
  onOpenEvidence
}) {

  const model = useMemo(
    () => selectKnowledge(knowledge, mitigation),
    [knowledge, mitigation]
  );

  const actions = useKnowledgeActions(onChanged);

  const [reviewReason, setReviewReason] = useState({});

  const [reviewOpen, setReviewOpen] = useState(null);

  // Nothing to show before a plan is approved: earlier cards explain it.
  if (model.status === 'inactive' || model.status === 'loading') return null;

  if (model.status === 'unavailable') {
    return (
      <section className="cl-plan" aria-label="Knowledge retention">
        <div className="cl-plan-heading"><h3 className="cl-section-heading">Knowledge retention</h3></div>
        <p className="cl-empty-text" role="status">{model.message}</p>
      </section>
    );
  }

  const hasContent = model.pending.length > 0 || model.retained.length > 0 || model.needsReview.length > 0 || model.outcomes.length > 0;

  return (

    <section className="cl-plan" aria-label="Knowledge retention" aria-busy={Boolean(mitigation?.reloading)}>

      <div className="cl-plan-heading">
        <h3 className="cl-section-heading">Knowledge retention</h3>
        <span className={`cl-plan-stage cl-plan-stage--${model.stageTone}`}>{model.stageLabel}</span>
      </div>

      <div className="cl-release-score-row">
        <div className="cl-release-score">
          <strong>{model.retainedCount}/{model.verified}</strong>
          <span>retained</span>
        </div>
        <div
          className="cl-release-bar"
          role="progressbar"
          aria-valuenow={model.progressPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Verified outcomes retained"
        >
          <span
            className={`cl-release-bar-fill cl-release-bar-fill--${model.stage === 'retained' ? 'success' : model.stage === 'needs-review' ? 'danger' : 'warning'}`}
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

      {actions.notice && (
        <p className={`cl-plan-notice cl-plan-notice--${actions.notice.tone}`} role="status">
          {actions.notice.text}
          <button type="button" className="cl-link-button" onClick={actions.clearNotice} aria-label="Dismiss">✕</button>
        </p>
      )}

      {!hasContent && (
        <p className="cl-empty-text">
          Verified outcomes can be retained here once S2 verification is recorded with proof.
        </p>
      )}

      {model.needsReview.length > 0 && (
        <div className="cl-verify-group">
          <h4 className="cl-verify-group-title">Retained outcomes needing review <span className="cl-muted">{model.needsReview.length}</span></h4>
          <ul className="cl-tracker-list">
            {model.needsReview.map(entry => {
              const open = reviewOpen === entry.actionId;
              const reason = reviewReason[entry.actionId] || '';
              const busy = actions.busy?.actionId === entry.actionId;
              return (
                <li key={entry.actionId} className="cl-tracker-item">
                  <div className="cl-tracker-details">
                    <strong>{entry.title}</strong>
                    <p className="cl-tracker-text">{entry.reason}</p>
                    {entry.retainedLine && <p className="cl-tracker-text cl-muted">{entry.retainedLine}</p>}
                    {entry.lesson && <p className="cl-tracker-text">Lesson: {entry.lesson}</p>}
                    {open ? (
                      <div className="cl-field cl-field--wide">
                        <span className="cl-field-label">Why withdraw this retained outcome? It stays in the record.</span>
                        <input
                          type="text"
                          className="cl-input"
                          maxLength={1000}
                          aria-label="Reason for withdrawing this retained outcome"
                          value={reason}
                          onChange={event => setReviewReason(current => ({ ...current, [entry.actionId]: event.target.value }))}
                        />
                        <div className="cl-inline-actions">
                          <button
                            type="button"
                            className="cl-secondary-button cl-secondary-button--danger"
                            disabled={Boolean(actions.busy) || reason.trim().length < 3}
                            onClick={async () => {
                              const response = await actions.run(
                                'withdraw',
                                withdrawPayload(reason, entry.actionId, model.revision),
                                { actionId: entry.actionId }
                              );
                              if (response?.success) {
                                setReviewOpen(null);
                                setReviewReason(current => ({ ...current, [entry.actionId]: '' }));
                              }
                            }}
                          >
                            {busy ? 'Withdrawing…' : 'Withdraw retained outcome'}
                          </button>
                          <button type="button" className="cl-link-button" onClick={() => setReviewOpen(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="cl-inline-actions">
                        {model.access.canRetain && (
                          <button type="button" className="cl-secondary-button cl-secondary-button--danger" disabled={Boolean(actions.busy)} onClick={() => setReviewOpen(entry.actionId)}>
                            Withdraw retained outcome
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {model.pending.length > 0 && (
        <div className="cl-verify-group">
          <h4 className="cl-verify-group-title">Verified outcomes awaiting sign-off <span className="cl-muted">{model.pending.length}</span></h4>
          <ul className="cl-tracker-list">
            {model.pending.map(item => (
              <KnowledgeItem
                key={item.actionId}
                item={item}
                access={model.access}
                revision={model.revision}
                actions={actions}
              />
            ))}
          </ul>
        </div>
      )}

      {model.retained.length > 0 && (
        <div className="cl-verify-group">
          <h4 className="cl-verify-group-title">Retained for future changes <span className="cl-muted">{model.retained.length}</span></h4>
          <ul className="cl-tracker-list">
            {model.retained.map(item => (
              <KnowledgeItem
                key={item.actionId}
                item={item}
                access={model.access}
                revision={model.revision}
                actions={actions}
              />
            ))}
          </ul>
        </div>
      )}

      {model.outcomes.length > 0 && (
        <div className="cl-verify-group">
          <h4 className="cl-verify-group-title">Retained from earlier changes <span className="cl-muted">{model.outcomes.length}</span></h4>
          <ul className="cl-knowledge-shared-list">
            {model.outcomes.slice(0, 6).map(outcome => (
              <li key={outcome.outcomeId} className="cl-knowledge-shared-item">
                <div className="cl-tracker-title">
                  <strong>{outcome.actionTitle}</strong>
                  {outcome.relevance?.relevant && <span className="cl-severity-pill cl-severity-low">Relevant</span>}
                </div>
                <div className="cl-tracker-meta">
                  <span>From {outcome.sourceIssueKey}</span>
                  {outcome.verifiedLine && <span> · {outcome.verifiedLine}</span>}
                  {outcome.retainedLine && <span> · {outcome.retainedLine}</span>}
                </div>
                <p className="cl-tracker-text">{outcome.relevanceLabel}</p>
                {outcome.completionCriteria && (
                  <p className="cl-tracker-text"><span className="cl-field-label">Done when</span> {outcome.completionCriteria}</p>
                )}
                {outcome.lesson && (
                  <p className="cl-knowledge-lesson">Lesson: {outcome.lesson}</p>
                )}
                <div className="cl-inline-actions">
                  <button type="button" className="cl-secondary-button" onClick={() => actions.openIssue(outcome.sourceIssueKey)}>
                    Open {outcome.sourceIssueKey}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="cl-plan-footer">
        <span>
          Only verified outcomes signed off by a person are retained. People who cannot open this issue cannot see it.
        </span>
        <button type="button" className="cl-link-button" onClick={() => onOpenEvidence?.()}>
          Retained knowledge record
        </button>
      </div>

    </section>

  );

}
