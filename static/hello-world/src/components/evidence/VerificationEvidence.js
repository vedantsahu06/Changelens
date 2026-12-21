import React, { useMemo } from 'react';

import EvidenceCard from './EvidenceCard';
import EvidenceField from './EvidenceField';
import EvidenceDetails from './EvidenceDetails';
import EvidenceEmpty from './EvidenceEmpty';

import { selectVerification } from '../../utils/verificationSelectors';


function proofText(proof) {

  if (proof.hidden) return 'A proof you cannot open';

  if (proof.deleted) return `${proof.kindLabel}: ${proof.title || 'file'} (removed since verification)`;

  const name = proof.kind === 'jira' ? `${proof.ref} · ${proof.title}` : proof.title;

  return `${proof.kindLabel}: ${name}${proof.detail ? ` (${proof.detail})` : ''}${proof.external ? ' · not checked by ChangeLens' : ''}`;

}


/**
 * Evidence section for S2 — Verification Engine: every verification
 * result with its proof (only proof the user can open is named), the
 * verification status of each risk, risks accepted without mitigation,
 * and the verification history. Read only.
 */
export default function VerificationEvidence({ verification, mitigation }) {

  const model = useMemo(() => selectVerification(verification, mitigation), [verification, mitigation]);

  if (model.status !== 'active') {
    return (
      <EvidenceEmpty
        title={model.status === 'inactive' ? 'Nothing verified yet' : 'Verification unavailable'}
        description={model.message}
      />
    );
  }

  const results = (verification.result.evidence || []).filter(item => item.kind === 'verification-result');

  return (

    <>

      <EvidenceCard title="Verification status" subtitle={model.headline}>
        <EvidenceField label="Stage" value={model.stageLabel} />
        <EvidenceField label="Verified" value={`${model.verified} of ${model.total} planned actions`} />
      </EvidenceCard>


      <EvidenceCard title="Verification results" subtitle="Each result records who checked the outcome against the definition of done, and the proof.">

        {results.length === 0 && <p className="cl-evidence-text">No verification has been recorded yet.</p>}

        {results.map(item => (

          <EvidenceDetails
            key={item.id}
            title={`${item.title} · ${item.revokedAt ? 'withdrawn' : item.outcome === 'verified' ? 'verified' : 'failed'}${item.current ? '' : ' (earlier)'}`}
          >
            <EvidenceField label="Jira work" value={item.workKey} />
            <EvidenceField label="By" value={`${item.by?.displayName || 'A team member'}${item.selfVerified ? ' (assignee of the work)' : ''}`} />
            <EvidenceField label="When" value={new Date(item.at).toLocaleString()} />
            <EvidenceField label="Definition of done" value={item.criteria} fallback="Not recorded" />
            {item.failureReason && <EvidenceField label="Did not meet" value={item.failureReason} />}
            {item.note && <EvidenceField label="Note" value={item.note} />}
            <EvidenceField label="Proof" value={item.proofs.length ? item.proofs.map(proofText).join('; ') : null} fallback="None" />
            {item.revokedAt && (
              <EvidenceField label="Withdrawn" value={`${new Date(item.revokedAt).toLocaleString()}${item.revokedBy?.displayName ? ` by ${item.revokedBy.displayName}` : ''}${item.revokeReason ? `: ${item.revokeReason}` : ''}`} />
            )}
          </EvidenceDetails>

        ))}

      </EvidenceCard>


      <EvidenceCard title="Verified and unresolved risks" subtitle="A risk counts as mitigated once one of its planned actions is verified.">
        <ul className="cl-evidence-sentences">
          {model.risks.map(risk => (
            <li key={risk.riskId}>
              <span className={`cl-tone-${risk.tone}`}>{risk.statusLabel}</span>: {risk.title}
              {risk.dropReasons.length > 0 ? ` (${risk.dropReasons.join('; ')})` : ''}
            </li>
          ))}
        </ul>
      </EvidenceCard>


      {model.history.length > 0 && (
        <EvidenceCard title="History" subtitle="Latest first.">
          <ul className="cl-evidence-sentences">
            {model.history.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                {new Date(entry.at).toLocaleString()} · {entry.event === 'revoked' ? 'Withdrawn' : entry.event === 'verified' ? 'Verified' : 'Failed'} · {entry.title}
                {entry.workKey ? ` · ${entry.workKey}` : ''}
                {entry.by?.displayName ? ` · ${entry.by.displayName}` : ''}
                {entry.reason ? ` · ${entry.reason}` : ''}
              </li>
            ))}
          </ul>
        </EvidenceCard>
      )}


      {model.limitations.length > 0 && (
        <EvidenceCard title="Limitations">
          <ul className="cl-evidence-sentences">
            {model.limitations.map(text => <li key={text}>{text}</li>)}
          </ul>
        </EvidenceCard>
      )}

    </>

  );

}
