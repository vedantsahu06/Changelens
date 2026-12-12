import React, { useCallback, useEffect, useState } from 'react';

import { router } from '@forge/bridge';

import EvidenceCard from '../EvidenceCard';
import EvidenceField from '../EvidenceField';

import ObligationActions from './ObligationActions';

import {
  BASIS_LABELS,
  EVIDENCE_STATUS_LABELS,
  EVIDENCE_TYPE_LABELS,
  categoryLabel,
  formatDate,
  obligationTone,
  ownerText,
  personName,
  severityClass,
  severityLabel,
  statusLabel,
  statusLozenge
} from '../../../utils/governanceSelectors';


/** Only site-relative Jira/Confluence paths and https links are opened. */
function safeHref(url) {
  if (typeof url !== 'string') return null;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return /^https:\/\//i.test(url) ? url : null;
}


/**
 * Opens a link through the Forge router: inside the panel iframe a plain
 * relative link would resolve against the app's own origin. External
 * links are confirmed by Jira before they open.
 */
function SourceLink({ href, children }) {
  return (
    <button
      type="button"
      className="cl-gov-link-button"
      onClick={() => { router.open(href).catch(() => {}); }}
    >
      {children}
    </button>
  );
}


/**
 * One governance obligation: a compact card that expands into full
 * details (why it exists, what completes it, evidence, history) and the
 * actions available to the current user.
 */
export default function ObligationCard({
  item,
  issueKey,
  people,
  viewerAccountId,
  busy,
  loadObligation,
  runAction
}) {

  const [expanded, setExpanded] = useState(false);

  const [detail, setDetail] = useState({ status: 'idle', obligation: null, error: null });

  const [message, setMessage] = useState(null);


  const load = useCallback(async () => {

    setDetail(current => ({ ...current, status: 'loading', error: null }));

    const response = await loadObligation(item.id);

    setDetail(response?.success
      ? { status: 'ready', obligation: response.obligation, error: null }
      : { status: 'error', obligation: null, error: response?.error?.message || 'The details could not be loaded.' });

  }, [item.id, loadObligation]);


  // Reload details when the obligation changes on the server.
  useEffect(() => {
    if (expanded) load();
  }, [expanded, item.updatedAt, load]);


  async function run(operation, payload) {

    setMessage(null);

    const response = await runAction(operation, payload);

    if (response?.success) {
      if (response.obligation) {
        setDetail({ status: 'ready', obligation: response.obligation, error: null });
      }

      setMessage({ tone: 'success', text: successText(operation, response) });
    } else {
      setMessage({ tone: 'error', text: response?.error?.message || 'The action could not be completed.' });
    }

    return response;

  }


  const obligation = detail.obligation;

  const headingId = `cl-gov-${item.id.replace(/[^a-z0-9-]/gi, '-')}`;


  return (

    <EvidenceCard tone={obligationTone(item)}>

      <div className="cl-gov-card-header">

        <div className="cl-gov-card-heading">

          <h4 id={headingId} className="cl-evidence-card-title">{item.title}</h4>

          <div className="cl-gov-badges">
            <span className={severityClass(item.severity)}>{severityLabel(item.severity)}</span>
            <span className={statusLozenge(item.status)}>{statusLabel(item.status)}</span>
            <span className="cl-gov-category">{categoryLabel(item.category)}</span>
            {item.detection?.state === 'no-longer-detected' && (
              <span className="cl-gov-category" title="The trigger for this obligation was not found in the latest evaluation.">
                No longer detected
              </span>
            )}
            {item.restricted && <span className="cl-gov-category">Restricted</span>}
          </div>

        </div>

        <button
          type="button"
          className="cl-evidence-toolbar-button"
          aria-expanded={expanded}
          aria-controls={`${headingId}-details`}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? 'Hide details' : 'Details'}
        </button>

      </div>


      <p className="cl-gov-description">{item.description}</p>

      <div className="cl-gov-meta">
        <EvidenceField label="Owner" value={ownerText(item.owner)} />
        <EvidenceField
          label="Evidence"
          value={
            item.missingEvidence?.length
              ? `${item.missingEvidence.length} required item(s) not yet verified`
              : 'All required evidence verified'
          }
        />
        {item.evidenceCounts?.submitted > 0 && (
          <EvidenceField label="Awaiting verification" value={String(item.evidenceCounts.submitted)} />
        )}
        {item.mitigationTask && (
          <EvidenceField
            label="Mitigation task"
            value={`${item.mitigationTask.issueKey}${item.mitigationTask.linkStatus === 'linked' ? '' : ' (not linked yet)'}`}
          />
        )}
        {item.statusReason && <EvidenceField label="Status note" value={item.statusReason} />}
      </div>


      {message && (
        <p className={`cl-gov-message cl-gov-message-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}


      {expanded && (

        <div id={`${headingId}-details`} className="cl-gov-detail">

          {detail.status === 'loading' && !obligation && (
            <p className="cl-gov-muted" role="status">Loading details…</p>
          )}

          {detail.status === 'error' && (
            <p className="cl-gov-message cl-gov-message-error" role="alert">
              {detail.error}{' '}
              <button type="button" className="cl-gov-link-button" onClick={load}>Try again</button>
            </p>
          )}

          {obligation && (
            <ObligationDetail
              obligation={obligation}
              issueKey={issueKey}
              people={people}
              viewerAccountId={viewerAccountId}
              busy={busy}
              run={run}
            />
          )}

        </div>

      )}

    </EvidenceCard>

  );

}


function successText(operation, response) {

  switch (operation) {
    case 'createMitigationTask': {
      const key = response.obligation?.mitigationTask?.issueKey;
      if (response.created) return `${key} was created${response.linked ? ' and linked' : ', but could not be linked yet'}.`;
      return response.linked === false ? `${key} could not be linked yet.` : `${key} is the mitigation task for this obligation.`;
    }
    case 'verifyGovernanceEvidence':
      if (response.outcome === 'verified') return 'Evidence verified.';
      if (response.outcome === 'rejected') return 'Evidence rejected.';
      if (response.outcome === 'inaccessible') return 'The evidence source is not accessible to you, so it was not accepted.';
      return 'The evidence source could not be checked, so it was not accepted.';
    case 'submitGovernanceEvidence':
      return 'Evidence submitted. It counts once someone else verifies it.';
    case 'waiveGovernanceObligation':
      return 'Obligation waived.';
    case 'acknowledgeGovernanceFinding':
      return 'Recorded.';
    case 'assignGovernanceOwner':
      return 'Owner updated.';
    default:
      return 'Updated.';
  }

}


function ObligationDetail({ obligation, issueKey, people, viewerAccountId, busy, run }) {

  if (obligation.restricted) {
    return (
      <p className="cl-gov-muted">
        Details are hidden because you cannot access one or more of the sources this obligation refers to.
      </p>
    );
  }

  const name = accountId => personName(accountId, people, viewerAccountId);

  return (

    <>

      <div className="cl-gov-detail-grid">
        <EvidenceField label="Rule" value={obligation.ruleName} />
        <EvidenceField label="Basis" value={BASIS_LABELS[obligation.basis] || obligation.basis} />
        <EvidenceField label="Source" value={obligation.sourceModule} />
        <EvidenceField label="Raised" value={formatDate(obligation.createdAt)} />
        {obligation.verifiedAt && (
          <EvidenceField label="Verified" value={`${formatDate(obligation.verifiedAt)} by ${name(obligation.verifiedBy)}`} />
        )}
      </div>


      {obligation.recommendation && (
        <section className="cl-gov-section">
          <h5>Recommended action</h5>
          <p>{obligation.recommendation}</p>
        </section>
      )}


      <section className="cl-gov-section">
        <h5>Completion criteria</h5>
        <ul className="cl-gov-list">
          {obligation.completionCriteria.map(criterion => <li key={criterion}>{criterion}</li>)}
        </ul>
      </section>


      <section className="cl-gov-section">
        <h5>Required evidence</h5>
        <ul className="cl-gov-list">
          {obligation.requiredEvidence.map(requirement => {
            const satisfied = obligation.evidenceCoverage?.satisfied?.some(item => item.requirementId === requirement.id);
            return (
              <li key={requirement.id}>
                <span className={satisfied ? 'cl-lozenge cl-lozenge-success' : 'cl-lozenge cl-lozenge-info'}>
                  {satisfied ? 'Verified' : 'Needed'}
                </span>{' '}
                {requirement.description}
                <span className="cl-gov-muted"> — accepts {requirement.acceptedTypes.map(type => EVIDENCE_TYPE_LABELS[type] || type).join(', ')}</span>
              </li>
            );
          })}
        </ul>
      </section>


      <section className="cl-gov-section">
        <h5>Evidence</h5>
        {obligation.evidence.length === 0 ? (
          <p className="cl-gov-muted">No evidence recorded yet.</p>
        ) : (
          <ul className="cl-gov-list">
            {obligation.evidence.map(item => {
              const href = safeHref(item.sourceUrl);
              return (
                <li key={item.id}>
                  <span className={item.verificationStatus === 'VERIFIED' ? 'cl-lozenge cl-lozenge-success' : item.verificationStatus === 'SUBMITTED' ? 'cl-lozenge cl-lozenge-info' : 'cl-lozenge cl-lozenge-danger'}>
                    {EVIDENCE_STATUS_LABELS[item.verificationStatus] || item.verificationStatus}
                  </span>{' '}
                  <strong>{EVIDENCE_TYPE_LABELS[item.type] || item.type}</strong>
                  {item.sourceReference && (
                    <> · {href
                      ? <SourceLink href={href}>{item.sourceReference}</SourceLink>
                      : item.sourceReference}</>
                  )}
                  <div className="cl-gov-muted">
                    {item.description}
                    {' — '}submitted by {name(item.submittedBy)} {formatDate(item.submittedAt)}
                    {item.verifiedBy && `, decided by ${name(item.verifiedBy)} ${formatDate(item.verifiedAt)}`}
                    {item.accessCheck === 'not-checked' && ' · external source, not checked by ChangeLens'}
                  </div>
                  {item.decisionNote && <div className="cl-gov-muted">Note: {item.decisionNote}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </section>


      {obligation.waiver && (
        <section className="cl-gov-section">
          <h5>Waiver</h5>
          <p>
            Waived by {name(obligation.waiver.authorizedBy)} on {formatDate(obligation.waiver.timestamp)}
            {obligation.waiver.originalSeverity && ` (severity ${severityLabel(obligation.waiver.originalSeverity).toLowerCase()})`}.
          </p>
          {obligation.waiver.reason && <p className="cl-gov-muted">Reason: {obligation.waiver.reason}</p>}
        </section>
      )}


      {obligation.mitigationTask && (
        <section className="cl-gov-section">
          <h5>Mitigation task</h5>
          <p>
            {safeHref(obligation.mitigationTask.issueUrl)
              ? <SourceLink href={obligation.mitigationTask.issueUrl}>{obligation.mitigationTask.issueKey}</SourceLink>
              : obligation.mitigationTask.issueKey}
            {' '}— created by {name(obligation.mitigationTask.createdBy)} {formatDate(obligation.mitigationTask.createdAt)}
            {obligation.mitigationTask.linkStatus !== 'linked' && ' (the link to this issue could not be created yet)'}.
          </p>
          <p className="cl-gov-muted">Completing the task does not verify this obligation.</p>
        </section>
      )}


      {obligation.acknowledgements.length > 0 && (
        <section className="cl-gov-section">
          <h5>Acknowledgements</h5>
          <ul className="cl-gov-list">
            {obligation.acknowledgements.map(ack => (
              <li key={ack.id}>
                {ack.acknowledgementType === 'REVIEW_COMPLETED' ? 'Review recorded' : 'Risk acknowledged'} by {name(ack.actorAccountId)} {formatDate(ack.timestamp)}: {ack.reason}
              </li>
            ))}
          </ul>
        </section>
      )}


      <section className="cl-gov-section">
        <h5>Actions</h5>
        <ObligationActions
          obligation={obligation}
          issueKey={issueKey}
          people={people}
          viewerAccountId={viewerAccountId}
          busy={busy}
          run={run}
        />
      </section>


      {obligation.activity.length > 0 && (
        <details className="cl-evidence-details">
          <summary>History ({obligation.activity.length})</summary>
          <ul className="cl-gov-list cl-gov-history">
            {obligation.activity.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <span className="cl-gov-muted">{formatDate(entry.at)} · {name(entry.actor)}</span> — {entry.detail}
              </li>
            ))}
          </ul>
        </details>
      )}

    </>

  );

}
