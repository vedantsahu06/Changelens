/**
 * Verified outcomes from S3 — Knowledge Retention for M4.
 *
 * M2 ranks retained verified outcomes from earlier changes and reports
 * them with provenance. M4 uses those outcomes as a source of remediation
 * recommendations: when no Jira historical fix covers a failure mechanism,
 * a matching verified outcome becomes a concrete "reuse the verified
 * mitigation" action and a comparable remediation strategy.
 *
 * A verified outcome is evidence for reuse, not a guarantee it applies to
 * this change. Its action always asks the engineer to confirm the context.
 */

export function verifiedOutcomeActionId(outcomeId) {

  return `M4:action:reuse-verified-outcome:${String(outcomeId || '')
    .replace(/^S3:outcome:/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .slice(0, 60)}`;

}


function round(value) {

  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

}


/**
 * Normalises the M2 verified outcomes for action generation and strategy
 * comparison. Only outcomes M2 already found relevant are present.
 */
export function buildVerifiedOutcomeRefs(m2) {

  const outcomes = Array.isArray(m2?.data?.verifiedOutcomes)
    ? m2.data.verifiedOutcomes
    : [];

  const seen = new Set();

  const refs = [];

  for (const outcome of outcomes) {

    if (!outcome?.id || seen.has(outcome.id)) continue;

    seen.add(outcome.id);

    const relevanceScore = Number.isFinite(outcome.relevanceScore)
      ? outcome.relevanceScore
      : 0;

    refs.push({
      id: outcome.id,
      actionId: verifiedOutcomeActionId(outcome.id),
      sourceIssueKey: outcome.sourceIssueKey || null,
      actionTitle: outcome.actionTitle || 'Verified mitigation',
      lesson: outcome.lesson || null,
      completionCriteria: outcome.completionCriteria || null,
      expectedEvidence: outcome.expectedEvidence || null,
      riskTitles: outcome.riskTitles || [],
      mechanisms: outcome.mechanisms || [],
      sharedMechanisms: outcome.sharedMechanisms || [],
      relevanceScore,
      relevanceTier: outcome.relevanceTier || null,
      // A verified outcome with proof is strong reuse evidence, but the
      // context still has to be confirmed for this change.
      confidence: round(0.6 + 0.4 * relevanceScore),
      evidenceRef: outcome.evidenceRef || `S3:evidence:outcome:${outcome.id}`,
      provenance: outcome.provenance || null,
      cautions: outcome.cautions || []
    });

  }

  return refs.sort((left, right) =>
    right.relevanceScore - left.relevanceScore ||
    String(left.sourceIssueKey || '').localeCompare(String(right.sourceIssueKey || ''))
  );

}


export function buildVerifiedOutcomeByMechanism(refs) {

  const byMechanism = new Map();

  for (const ref of refs || []) {

    for (const mechanism of ref.mechanisms || []) {

      if (!byMechanism.has(mechanism)) byMechanism.set(mechanism, []);

      byMechanism.get(mechanism).push(ref);

    }

  }

  return byMechanism;

}
