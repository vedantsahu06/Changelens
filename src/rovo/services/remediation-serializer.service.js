/**
 * Serialises an M4 — Remediation Intelligence result for the Rovo agent.
 *
 * The full module result is large and full of internal identifiers
 * (action and risk IDs, graph node IDs, scores used for sorting). Rovo
 * only needs the plan in words, so this serializer keeps a bounded,
 * explanation-friendly subset and translates every internal value
 * (priority levels, statuses, strategy IDs, severities) into plain
 * wording. Rovo quoted raw values such as "P1" or "in-progress" before,
 * which read as jargon to users.
 */

const LIMITS = {
  actions: 15,
  risks: 20,
  fixes: 5,
  steps: 4,
  text: 400
};


const PRIORITY_WORDING = {
  P1: 'Must do before release',
  P2: 'Should do before release',
  P3: 'Follow-up after release',
  done: 'Already covered by completed work'
};


const ROLLOUT_WORDING = {
  P1: 'Must do during rollout',
  P2: 'Do during rollout',
  P3: 'Do during rollout'
};


function priorityWording(action) {

  const level = action.priority?.level;

  return action.phase === 'during-release' && ROLLOUT_WORDING[level]
    ? ROLLOUT_WORDING[level]
    : words(PRIORITY_WORDING, level);

}


const STATUS_WORDING = {
  proposed: 'Not started',
  'in-progress': 'Work already planned or under way',
  done: 'Covered by completed work (still to be verified)'
};


const COVERAGE_WORDING = {
  unaddressed: 'Not yet addressed',
  'in-progress': 'Work under way',
  addressed: 'Covered by completed work (still to be verified)'
};


const SEVERITY_WORDING = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Low (informational only)',
  unknown: 'Unknown (some sources could not be checked)',
  'none-detected': 'None found'
};


const SOURCE_WORDING = {
  M1: 'Blast radius',
  M2: 'Incident history',
  M3: 'Change governance'
};


const BASIS_WORDING = {
  explicit: 'Based on explicit Jira links or recorded facts',
  history: 'Based on recorded history (previous incidents, fixes or postmortems)',
  inferred: 'Based on similarity, not on a Jira link',
  potential: 'Based on a possible, unconfirmed impact',
  playbook: 'Based on general engineering practice for this failure mode',
  containment: 'Limits impact; does not remove the cause',
  'verified-outcome': 'Based on a verified outcome retained from an earlier change (confirm it fits this change)'
};


const VERDICT_WORDING = {
  recommended: 'Recommended starting point',
  'usable-with-care': 'Usable with care',
  'insufficient-detail': 'Not enough recorded detail to reuse',
  'not-applicable': 'Does not cover this change\'s failure modes',
  avoid: 'Did not hold; do not rely on it alone'
};


const LEVEL_WORDING = {
  high: 'High',
  medium: 'Medium',
  low: 'Low'
};


function clip(value) {

  if (typeof value !== 'string') return value ?? null;

  return value.length > LIMITS.text
    ? `${value.slice(0, LIMITS.text - 1)}…`
    : value;

}


function words(map, value) {

  return map[value] || value || null;

}


function serializeStrategy(strategy) {

  return {
    name: strategy.name,
    role: strategy.kind === 'complement' ? 'Complement to a fix (contains impact)' : 'Fix',
    available: strategy.available,
    whyNotAvailable: strategy.available ? null : clip(strategy.unavailableReason),
    recommended: strategy.recommended,
    rankAmongFixes: strategy.rank,
    score: strategy.score,
    confidence: words(LEVEL_WORDING, strategy.confidence),
    effort: words(LEVEL_WORDING, strategy.effort),
    failureModesCoveredByPreviousFixes: (strategy.mechanismPlan || [])
      .filter(item => item.approach === 'reuse')
      .map(item => item.label),
    failureModesNeedingNewSafeguards: (strategy.mechanismPlan || [])
      .filter(item => item.approach === 'safeguard')
      .map(item => item.label),
    planPerFailureMode: (strategy.mechanismPlan || []).map(item => ({
      failureMode: item.label,
      approach: item.approach === 'reuse'
        ? `Reuse the fix from ${item.reference}`
        : 'Design a new safeguard',
      detail: clip(item.description)
    })),
    pros: (strategy.pros || []).map(clip),
    cons: (strategy.cons || []).map(clip)
  };

}


export function serializeRemediationForRovo(result) {

  const data = result?.data || {};

  const summary = result?.summary || {};

  const risksById = new Map((data.risks || []).map(risk => [risk.id, risk]));

  const actionsById = new Map((data.actions || []).map(action => [action.id, action]));

  const strategies = data.strategies || [];

  const recommended = strategies.find(item => item.id === data.recommendedStrategyId) || null;

  const complement = strategies.find(item => item.kind === 'complement' && item.available && item.id !== recommended?.id) || null;


  return {

    module: 'M4',

    name: 'Remediation Intelligence',

    analysisCompleteness: result?.status === 'completed'
      ? 'Complete'
      : 'Partial (some inputs were missing; see limitations)',

    summary: {
      headline: summary.headline || null,
      remainingRisk: words(SEVERITY_WORDING, summary.residualRisk),
      risksFound: summary.risksIdentified ?? 0,
      risksNotYetAddressed: summary.unaddressedRisks ?? 0,
      risksWithWorkUnderWay: summary.inProgressRisks ?? 0,
      risksCoveredByCompletedWork: summary.addressedRisks ?? 0,
      actionsToDoBeforeRelease: summary.mustDoBeforeRelease ?? summary.actionsByPriority?.P1 ?? 0,
      actionsRequiredDuringRollout: summary.mustDoDuringRollout ?? 0,
      actionsRecommendedBeforeRelease: summary.actionsByPriority?.P2 ?? 0,
      followUpActions: summary.actionsByPriority?.P3 ?? 0,
      recommendedApproach: summary.recommendedStrategyName || null
    },

    recommendedApproach: recommended
      ? {
          ...serializeStrategy(recommended),
          why: clip(data.strategyRationale),
          useAlongside: complement ? complement.name : null
        }
      : {
          name: null,
          why: clip(data.strategyRationale)
        },

    strategyComparison: strategies.map(serializeStrategy),

    actions: (data.actions || [])
      .slice(0, LIMITS.actions)
      .map(action => ({
        order: action.rank,
        priority: priorityWording(action),
        title: clip(action.title),
        why: clip(action.description),
        steps: (action.steps || []).slice(0, LIMITS.steps).map(clip),
        doneWhen: clip(action.completionCriteria),
        evidenceNeeded: clip(action.expectedEvidence),
        status: words(STATUS_WORDING, action.status),
        existingWork: (action.trackedBy || []).map(item => ({
          key: item.key,
          status: item.status
        })),
        suggestedOwner: action.owner?.displayName || null,
        ownerSuggestedBecause: action.owner?.basis || null,
        mitigates: (action.mitigates || [])
          .map(id => risksById.get(id)?.title)
          .filter(Boolean)
          .slice(0, 4)
          .map(clip),
        basedOnHistory: action.historicalBasis || [],
        basis: words(BASIS_WORDING, action.basis),
        quotedLesson: clip(action.quotedLesson || null),
        link: action.link || null,
        cautions: (action.cautions || []).map(clip)
      })),

    risks: (data.risks || [])
      .slice(0, LIMITS.risks)
      .map(risk => ({
        title: clip(risk.title),
        identifiedBy: words(SOURCE_WORDING, risk.source),
        severity: words(SEVERITY_WORDING, risk.severity),
        coverage: words(COVERAGE_WORDING, risk.status),
        mitigatedBy: (risk.actionIds || [])
          .map(id => actionsById.get(id)?.title)
          .filter(Boolean)
          .slice(0, 3)
          .map(clip)
      })),

    previousFixes: (data.historicalFixes || [])
      .slice(0, LIMITS.fixes)
      .map(fix => ({
        key: fix.key,
        summary: clip(fix.summary),
        verdict: words(VERDICT_WORDING, fix.verdict),
        compatibility: fix.compatibility,
        recordedFix: clip(fix.fixStatement),
        implementation: (fix.pullRequests || []).map(pullRequest => pullRequest.title).filter(Boolean),
        reasons: (fix.reasons || []).map(clip),
        cautions: (fix.cautions || []).map(clip)
      })),

    approachesToAvoid: (data.approachesToAvoid || []).map(item => ({
      key: item.key,
      reason: clip(item.reason),
      guidance: clip(item.guidance)
    })),

    plan: data.mitigationPlan
      ? {
          state: 'Draft. It needs an engineer to review and approve it; nothing has been created or changed.',
          nextStep: data.mitigationPlan.nextStep,
          phases: (data.mitigationPlan.phases || [])
            .filter(phase => phase.actionIds.length > 0)
            .map(phase => ({
              phase: phase.title,
              actions: phase.actionIds
                .map(id => actionsById.get(id)?.title)
                .filter(Boolean)
                .map(clip)
            })),
          actionsWithoutSuggestedOwner: data.mitigationPlan.totals?.withoutSuggestedOwner ?? 0
        }
      : null,

    limitations: (result?.limitations || [])
      .map(item => (typeof item === 'string' ? item : item?.message))
      .filter(Boolean)
      .map(clip),

    interpretationGuidance: [
      'This is a proposed plan, not an approved one. Never say a plan was approved, tasks were created or work was assigned.',
      'Suggested owners are the Jira assignees of the related work; the approving engineer confirms them.',
      'Covered by completed work means connected work is done; it still needs verification before release.',
      'Strategy scores and fix compatibility rank options; they are not probabilities of success.',
      'Safeguards based on general engineering practice must be adapted to the code base.',
      'Containment (staged rollout, rollback, monitoring) limits impact but does not remove the cause.',
      'Missing inputs or sources are not evidence that a risk is absent.'
    ]

  };

}
