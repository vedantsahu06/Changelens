import React, { useMemo, useState } from 'react';

import EvidenceEmpty from '../EvidenceEmpty';

import ObligationCard from './ObligationCard';

import { useGovernance } from '../../../hooks/useGovernance';

import {
  EMPTY_FILTERS,
  STATUS_LABELS,
  categoryLabel,
  describeGovernance,
  filterObligations,
  filterOptions,
  formatDate,
  personName,
  severityLabel
} from '../../../utils/governanceSelectors';

import '../../../styles/governance.css';


const COUNTERS = [
  { key: 'open', label: 'Open' },
  { key: 'openCritical', label: 'Critical open', tone: 'danger' },
  { key: 'openHigh', label: 'High open', tone: 'danger' },
  { key: 'pendingVerification', label: 'Awaiting verification' },
  { key: 'blocked', label: 'Blocked', tone: 'warning' },
  { key: 'unassigned', label: 'Unassigned' },
  { key: 'verified', label: 'Verified', tone: 'success' },
  { key: 'waived', label: 'Waived' }
];


/**
 * M3 Validation & Governance view (inside the Evidence tab).
 *
 * Shows the governance obligations for this change: what must be
 * validated, reviewed or resolved before it proceeds, who owns each item,
 * what evidence exists, and what is still missing. Obligations come from
 * fixed, deterministic rules applied to the blast radius (M1), incident
 * history (M2) and documentation, never from AI.
 *
 * `snapshotId` is the persisted context snapshot used for evaluation.
 */
export default function GovernanceView({ snapshotId, onChanged = null }) {

  const governance = useGovernance({ onChanged });

  const { status, overview, error, busy } = governance;

  const [filters, setFilters] = useState(EMPTY_FILTERS);

  const [evaluateError, setEvaluateError] = useState(null);


  const options = useMemo(() => filterOptions(overview?.obligations), [overview]);

  const visible = useMemo(
    () => filterObligations(overview?.obligations, filters, overview?.viewerAccountId),
    [overview, filters]
  );

  const filtering = Object.values(filters).some(Boolean);


  async function onEvaluate() {
    setEvaluateError(null);

    const response = await governance.evaluate(snapshotId);

    if (!response?.success) {
      setEvaluateError(response?.error?.message || 'Governance evaluation failed.');
    }
  }

  const setFilter = name => event => setFilters(current => ({ ...current, [name]: event.target.value }));


  if (status === 'loading') {
    return <p className="cl-gov-muted" role="status">Loading governance…</p>;
  }

  if (status === 'error' && !overview) {
    return (
      <div className="cl-gov-message cl-gov-message-error" role="alert">
        {error || 'Governance is unavailable.'}{' '}
        <button type="button" className="cl-gov-link-button" onClick={governance.reload}>Try again</button>
      </div>
    );
  }


  const permissions = overview?.permissions || {};

  const evaluation = overview?.lastEvaluation;

  const people = overview?.people || [];


  return (

    <div className="cl-gov">

      <div className="cl-gov-header">

        <div>
          <p className="cl-gov-state">{describeGovernance(overview)}</p>
          {evaluation && (
            <p className="cl-gov-muted">
              Last evaluated {formatDate(evaluation.evaluatedAt)} by {personName(evaluation.evaluatedBy, people, overview.viewerAccountId)}
              {' · '}{evaluation.policySource === 'project' ? 'project policy' : 'default policy'}
            </p>
          )}
        </div>

        {permissions.canEdit && (
          <button
            type="button"
            className="cl-primary-button"
            onClick={onEvaluate}
            disabled={Boolean(busy) || !snapshotId}
            title={!snapshotId ? 'Engineering context must be discovered and saved first.' : undefined}
          >
            {busy === 'evaluate'
              ? 'Evaluating…'
              : overview?.evaluated ? 'Re-evaluate' : 'Evaluate governance'}
          </button>
        )}

      </div>


      {!snapshotId && permissions.canEdit && (
        <p className="cl-gov-muted">The engineering context has not been saved yet, so governance cannot be evaluated.</p>
      )}

      {(evaluateError || (error && overview)) && (
        <p className="cl-gov-message cl-gov-message-error" role="alert">{evaluateError || error}</p>
      )}

      {evaluation?.policyChangedSinceEvaluation && (
        <p className="cl-gov-message cl-gov-message-warning" role="status">
          The project governance policy changed after the last evaluation. Re-evaluate to apply it.
        </p>
      )}

      {overview?.accessCheckFailed && (
        <p className="cl-gov-message cl-gov-message-warning" role="status">
          Access to some sources could not be checked, so obligations referring to them are hidden.
        </p>
      )}

      {overview?.changes && (
        <p className="cl-gov-message cl-gov-message-success" role="status">
          Evaluation complete: {overview.changes.created} new, {overview.changes.updated} updated
          {overview.changes.verified ? `, ${overview.changes.verified} verified automatically` : ''}
          {overview.changes.reopened ? `, ${overview.changes.reopened} reopened` : ''}
          {overview.changes.noLongerDetected ? `, ${overview.changes.noLongerDetected} no longer detected` : ''}.
        </p>
      )}


      {!overview?.evaluated && (
        <EvidenceEmpty
          title="Governance has not been evaluated for this change"
          description={
            permissions.canEdit
              ? 'Evaluate governance to see which reviews, validations and dependencies this change needs.'
              : 'Someone with permission to edit this issue needs to evaluate governance first.'
          }
        />
      )}


      {overview?.evaluated && (

        <>

          <div className="cl-gov-counters" aria-label="Governance summary">
            {COUNTERS.map(counter => (
              <div key={counter.key} className={`cl-gov-counter${counter.tone && overview.summary[counter.key] > 0 ? ` cl-gov-counter-${counter.tone}` : ''}`}>
                <span className="cl-gov-counter-value">{overview.summary[counter.key] ?? 0}</span>
                <span className="cl-gov-counter-label">{counter.label}</span>
              </div>
            ))}
          </div>


          {(evaluation?.limitations || []).length > 0 && (
            <details className="cl-evidence-details">
              <summary>What could not be assessed ({evaluation.limitations.length})</summary>
              <ul className="cl-gov-list">
                {evaluation.limitations.map(item => <li key={item.id || item.code}>{item.message}</li>)}
              </ul>
            </details>
          )}


          {overview.obligations.length === 0 ? (

            <EvidenceEmpty
              title="No governance obligations"
              description="None of the governance rules applies to this change with the current policy."
            />

          ) : (

            <>

              <div className="cl-gov-filters" role="group" aria-label="Filter obligations">

                <select className="cl-gov-input" aria-label="Severity" value={filters.severity} onChange={setFilter('severity')}>
                  <option value="">All severities</option>
                  {options.severities.map(value => <option key={value} value={value}>{severityLabel(value)}</option>)}
                </select>

                <select className="cl-gov-input" aria-label="Status" value={filters.status} onChange={setFilter('status')}>
                  <option value="">All statuses</option>
                  <option value="open">Open</option>
                  {options.statuses.map(value => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
                </select>

                <select className="cl-gov-input" aria-label="Category" value={filters.category} onChange={setFilter('category')}>
                  <option value="">All categories</option>
                  {options.categories.map(value => <option key={value} value={value}>{categoryLabel(value)}</option>)}
                </select>

                <select className="cl-gov-input" aria-label="Owner" value={filters.owner} onChange={setFilter('owner')}>
                  <option value="">All owners</option>
                  <option value="me">Owned by me</option>
                  <option value="unassigned">Unassigned</option>
                  {options.owners.map(owner => <option key={owner.value} value={owner.value}>{owner.label}</option>)}
                </select>

                <select className="cl-gov-input" aria-label="Rule" value={filters.rule} onChange={setFilter('rule')}>
                  <option value="">All rules</option>
                  {options.rules.map(rule => <option key={rule.value} value={rule.value}>{rule.label}</option>)}
                </select>

                {filtering && (
                  <button type="button" className="cl-evidence-toolbar-button" onClick={() => setFilters(EMPTY_FILTERS)}>
                    Clear filters
                  </button>
                )}

              </div>


              <p className="cl-evidence-count">
                {visible.length} of {overview.obligations.length} obligations
              </p>


              {visible.length === 0 && (
                <EvidenceEmpty title="No matching obligations" description="Change or clear the filters." />
              )}


              <div className="cl-gov-cards">
                {visible.map(item => (
                  <ObligationCard
                    key={item.id}
                    item={item}
                    issueKey={overview.issueKey}
                    people={people}
                    viewerAccountId={overview.viewerAccountId}
                    busy={busy}
                    loadObligation={governance.loadObligation}
                    runAction={governance.runAction}
                  />
                ))}
              </div>

            </>

          )}

        </>

      )}

    </div>

  );

}
