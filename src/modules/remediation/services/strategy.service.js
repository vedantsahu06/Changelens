/**
 * Remediation strategy comparison for M4 — Remediation Intelligence.
 *
 * The architecture asks M4 to "generate, explain and compare remediation
 * strategies". M2 classifies whether a previous fix can be reused,
 * adapted, or whether none applies. M4 turns that classification into
 * concrete, comparable strategies for the failure mechanisms the change
 * shares with history:
 *
 *   proven-fix      reuse one previous fix that covers the mechanisms
 *                   (M2 "reuse").
 *   adapted-fix     combine several partial previous fixes and design
 *                   safeguards for what they leave uncovered (M2 "adapt").
 *   new-safeguards  design safeguards for this change from the safeguard
 *                   playbook, without relying on previous code (always
 *                   possible when mechanisms are known; what M2 "generate"
 *                   leaves to M4).
 *   containment     staged rollout, rollback and monitoring. It limits
 *                   impact but removes no cause, so it complements a fix
 *                   strategy and is never ranked against them.
 *
 * Each fix strategy gets an explainable score:
 *
 *   45%  confidence      compatibility of the reused fixes (0.5 for
 *                        playbook safeguards, which have no local proof)
 *   30%  history-backed  share of mechanisms covered by a previous fix
 *   25%  effort          lower effort scores higher
 *
 * The highest-scoring available fix strategy is recommended. Scores rank
 * strategies; they are not probabilities of success.
 */

import {
  resolveFixCoverage
} from './historical-fix.service.js';

import {
  buildVerifiedOutcomeRefs,
  buildVerifiedOutcomeByMechanism
} from './verified-outcome.service.js';

import {
  getMechanismLabel
} from '../../incident-memory/index.js';

import {
  SAFEGUARD_PLAYBOOK
} from '../config/remediation.config.js';


const SCORE_WEIGHTS = Object.freeze({
  confidence: 0.45,
  historyBacked: 0.3,
  effort: 0.25
});

const PLAYBOOK_CONFIDENCE = 0.5;

const EFFORT_POINTS = { low: 1, medium: 2, high: 3 };

const EFFORT_SCORE = { low: 1, medium: 0.6, high: 0.3 };


function round(value) {

  return Math.round(value * 1000) / 1000;

}


function confidenceLevel(value) {

  if (value >= 0.7) return 'high';

  if (value >= 0.45) return 'medium';

  return 'low';

}


function effortLevel(points) {

  if (points <= 2) return 'low';

  if (points <= 5) return 'medium';

  return 'high';

}


function label(mechanism) {

  return getMechanismLabel(mechanism);

}


/**
 * Builds one fix strategy from a per-mechanism approach list.
 */
function buildFixStrategy({
  id,
  name,
  approaches,
  actionsById,
  verificationActionIds,
  pros,
  cons
}) {

  const historyBacked = approaches.filter(item => item.approach === 'reuse');

  const confidence = approaches.length > 0
    ? approaches.reduce((sum, item) => sum + item.confidence, 0) / approaches.length
    : 0;

  const historyRatio = approaches.length > 0
    ? historyBacked.length / approaches.length
    : 0;

  // Reusing one fix for several mechanisms is one piece of work.
  const reuseKeys = new Set(historyBacked.map(item => item.reference));

  const points =
    reuseKeys.size * EFFORT_POINTS.medium +
    approaches.filter(item => item.approach === 'safeguard').length * EFFORT_POINTS.high;

  const effort = effortLevel(points);

  const score = round(
    SCORE_WEIGHTS.confidence * confidence +
    SCORE_WEIGHTS.historyBacked * historyRatio +
    SCORE_WEIGHTS.effort * EFFORT_SCORE[effort]
  );

  const actionIds = [
    ...new Set(
      approaches
        .map(item => item.actionId)
        .filter(actionId => actionId && actionsById.has(actionId))
    )
  ];

  return {
    id,
    name,
    kind: 'fix',
    available: true,
    unavailableReason: null,
    mechanismPlan: approaches.map(item => ({
      mechanism: item.mechanism,
      label: label(item.mechanism),
      approach: item.approach,
      reference: item.reference || null,
      description: item.description,
      confidence: round(item.confidence)
    })),
    coveredByHistory: historyBacked.map(item => item.mechanism),
    needsNewSafeguards: approaches
      .filter(item => item.approach === 'safeguard')
      .map(item => item.mechanism),
    historicalBasis: [...reuseKeys],
    actionIds,
    verificationActionIds,
    effort,
    confidence: confidenceLevel(confidence),
    confidenceScore: round(confidence),
    historyBackedRatio: round(historyRatio),
    score,
    pros,
    cons
  };

}


function unavailable(id, name, reason) {

  return {
    id,
    name,
    kind: 'fix',
    available: false,
    unavailableReason: reason,
    mechanismPlan: [],
    coveredByHistory: [],
    needsNewSafeguards: [],
    historicalBasis: [],
    actionIds: [],
    verificationActionIds: [],
    effort: null,
    confidence: null,
    confidenceScore: null,
    historyBackedRatio: null,
    score: null,
    pros: [],
    cons: []
  };

}


function safeguardApproach(mechanism) {

  const playbook = SAFEGUARD_PLAYBOOK[mechanism];

  return {
    mechanism,
    approach: 'safeguard',
    reference: null,
    actionId: `M4:action:safeguard:${mechanism}`,
    confidence: PLAYBOOK_CONFIDENCE,
    description: playbook
      ? `${playbook.title}: ${playbook.steps[0]}`
      : `Design a safeguard against ${label(mechanism).toLowerCase()}.`
  };

}


/**
 * Builds and ranks the remediation strategies.
 *
 * @returns {{ strategies: Array, recommendedStrategyId: string|null, rationale: string }}
 */
export function compareStrategies({ m2, actions, historical, change }) {

  const strategy = m2?.data?.resolutionStrategy || { mode: 'generate', references: [] };

  const targets = historical?.targetMechanisms || [];

  const fixesByKey = new Map((historical?.fixes || []).map(fix => [fix.key, fix]));

  const actionsById = new Map(actions.map(action => [action.id, action]));

  const verificationActionIds = actions
    .filter(action => action.type === 'test')
    .map(action => action.id);

  const references = resolveFixCoverage(strategy, historical).references;

  // S3 retained verified outcomes are alternative reuse references when no
  // Jira historical fix covers a failure mechanism.
  const verifiedOutcomes = buildVerifiedOutcomeRefs(m2);

  const verifiedByMechanism = buildVerifiedOutcomeByMechanism(verifiedOutcomes);

  const strategies = [];


  const noMechanisms =
    'Incident Memory found no failure mechanism this change shares with history, so the plan focuses on dependencies, coordination and verification.';


  // Approach for one mechanism using the given references.

  function reuseApproach(mechanism, candidates) {

    const covering = candidates
      .filter(reference => (reference.coveredMechanisms || []).includes(mechanism))
      .sort((left, right) =>
        (fixesByKey.get(right.key)?.compatibility ?? right.relevanceScore ?? 0) -
        (fixesByKey.get(left.key)?.compatibility ?? left.relevanceScore ?? 0)
      )[0];

    if (!covering) return safeguardApproach(mechanism);

    const fix = fixesByKey.get(covering.key);

    return {
      mechanism,
      approach: 'reuse',
      reference: covering.key,
      actionId: `M4:action:reuse-fix:${covering.key}`,
      confidence: fix?.compatibility ?? covering.relevanceScore ?? PLAYBOOK_CONFIDENCE,
      description: covering.fixStatement
        ? `Reuse the fix from ${covering.key}: ${covering.fixStatement}`
        : `Reuse the fix from ${covering.key}.`
    };

  }


  function verifiedOutcomeApproach(mechanism) {

    const best = (verifiedByMechanism.get(mechanism) || [])
      .slice()
      .sort((left, right) => right.relevanceScore - left.relevanceScore)[0];

    if (!best) return null;

    return {
      mechanism,
      approach: 'reuse',
      reference: best.sourceIssueKey,
      actionId: best.actionId,
      confidence: best.confidence,
      description: `Reuse the verified outcome from ${best.sourceIssueKey}: ${best.actionTitle}`
    };

  }


  // 0. Verified outcomes retained by S3 (when they cover mechanisms that
  // no Jira historical fix covers). Only present when S3 knowledge is
  // actually used, so analyses without it keep the same strategies.

  if (targets.length > 0 && verifiedOutcomes.length > 0) {

    const approaches = targets.map(mechanism => {
      const historicalCovering = references.filter(reference =>
        (reference.coveredMechanisms || []).includes(mechanism)
      );
      if (historicalCovering.length > 0) {
        return reuseApproach(mechanism, historicalCovering);
      }
      return verifiedOutcomeApproach(mechanism) || safeguardApproach(mechanism);
    });

    const verifiedUsed = approaches.filter(item =>
      item.reference && verifiedByMechanism.has(item.mechanism) &&
      !references.some(reference => reference.key === item.reference)
    );

    if (verifiedUsed.length > 0) {

      const keys = [...new Set(verifiedUsed.map(item => item.reference))];

      const uncovered = approaches.filter(item => item.approach === 'safeguard');

      strategies.push(buildFixStrategy({
        id: 'verified-outcomes',
        name: `Reuse verified outcomes from ${keys.join(', ')}`,
        approaches,
        actionsById,
        verificationActionIds,
        pros: [
          `Builds on mitigation work verified with proof for ${keys.join(', ')}.`,
          'Retained by ChangeLens Knowledge Retention after human sign-off.',
          uncovered.length === 0
            ? 'Covers every failure mechanism this change shares with history.'
            : null
        ].filter(Boolean),
        cons: [
          'The outcomes were verified for earlier changes; confirm they fit this change.',
          uncovered.length > 0
            ? `Still needs a safeguard for ${uncovered.map(item => label(item.mechanism).toLowerCase()).join(' or ')}.`
            : null,
          'The retained lesson is guidance from an earlier team, not proof it works here.'
        ].filter(Boolean)
      }));

    }

  }


  // 1. Proven fix (one previous fix).

  if (targets.length === 0) {

    strategies.push(unavailable('proven-fix', 'Reuse a proven fix', noMechanisms));

  } else if (strategy.mode === 'reuse' && references.length > 0) {

    const reference = references[0];

    const fix = fixesByKey.get(reference.key);

    const approaches = targets.map(mechanism => reuseApproach(mechanism, [reference]));

    const uncovered = approaches.filter(item => item.approach === 'safeguard');

    strategies.push(buildFixStrategy({
      id: 'proven-fix',
      name: `Reuse the proven fix from ${reference.key}`,
      approaches,
      actionsById,
      verificationActionIds,
      pros: [
        `Builds on a fix that resolved ${reference.key} effectively.`,
        fix?.verificationLevel === 'merged-implementation'
          ? 'A merged implementation exists to start from.'
          : null,
        uncovered.length === 0
          ? 'Covers every failure mechanism this change shares with history.'
          : null
      ].filter(Boolean),
      cons: [
        ...(strategy.cautions || []),
        ...(fix?.cautions || []),
        uncovered.length > 0
          ? `The fix recorded for ${reference.key} does not cover ${uncovered.map(item => label(item.mechanism).toLowerCase()).join(' or ')}, so this approach adds a new safeguard for ${uncovered.length === 1 ? 'it' : 'them'}.`
          : null,
        'The fix was made for an earlier situation; confirm it fits this change before reusing it.'
      ].filter(Boolean)
    }));

  } else {

    strategies.push(unavailable(
      'proven-fix',
      'Reuse a proven fix',
      strategy.mode === 'adapt'
        ? 'No single previous fix covers every failure mechanism of this change.'
        : strategy.rationale || 'No effective, compatible previous fix with recorded details was found.'
    ));

  }


  // 2. Adapted fix (several previous fixes plus safeguards for the rest).

  if (targets.length === 0) {

    strategies.push(unavailable('adapted-fix', 'Adapt and combine previous fixes', noMechanisms));

  } else if (strategy.mode === 'adapt' && references.length > 0) {

    const approaches = targets.map(mechanism => reuseApproach(mechanism, references));

    const keys = [...new Set(approaches.filter(item => item.reference).map(item => item.reference))];

    const uncovered = approaches.filter(item => item.approach === 'safeguard');

    strategies.push(buildFixStrategy({
      id: 'adapted-fix',
      name: `Adapt and combine the fixes from ${keys.join(', ')}`,
      approaches,
      actionsById,
      verificationActionIds,
      pros: [
        `Reuses what worked for ${keys.join(', ')}.`,
        'Each mechanism is matched to the most compatible previous fix.'
      ],
      cons: [
        ...(strategy.cautions || []),
        'The fixes were made for different situations; combining them needs design work.',
        uncovered.length > 0
          ? `Needs new safeguards for ${uncovered.map(item => label(item.mechanism).toLowerCase()).join(', ')}.`
          : null
      ].filter(Boolean)
    }));

  } else {

    strategies.push(unavailable(
      'adapted-fix',
      'Adapt and combine previous fixes',
      strategy.mode === 'reuse'
        ? 'A single proven fix already covers the shared failure mechanisms.'
        : strategy.rationale || 'No effective previous fix covers part of this change.'
    ));

  }


  // 3. New safeguards (playbook).

  const playbookTargets = targets.filter(mechanism => SAFEGUARD_PLAYBOOK[mechanism]);

  if (playbookTargets.length === 0) {

    strategies.push(unavailable(
      'new-safeguards',
      'Design new safeguards',
      targets.length === 0
        ? noMechanisms
        : 'No safeguard playbook entry matches the failure mechanisms of this change.'
    ));

  } else {

    strategies.push(buildFixStrategy({
      id: 'new-safeguards',
      name: 'Design new safeguards for this change',
      approaches: playbookTargets.map(safeguardApproach),
      actionsById,
      verificationActionIds,
      pros: [
        `Designed for ${change.key} rather than an earlier situation.`,
        'Does not depend on old code or on how a previous team solved it.'
      ],
      cons: [
        'No historical proof that these safeguards work in this code base.',
        'Usually the most design and implementation effort.'
      ]
    }));

  }


  // 4. Containment (complement).

  const containmentActions = actions.filter(action =>
    action.type === 'rollout' || action.type === 'monitoring'
  );

  strategies.push(containmentActions.length > 0
    ? {
        id: 'containment',
        name: 'Contain the impact during rollout',
        kind: 'complement',
        available: true,
        unavailableReason: null,
        mechanismPlan: [],
        coveredByHistory: [],
        needsNewSafeguards: [],
        historicalBasis: [],
        actionIds: containmentActions.map(action => action.id),
        verificationActionIds: [],
        effort: containmentActions.length > 2 ? 'medium' : 'low',
        confidence: null,
        confidenceScore: null,
        historyBackedRatio: null,
        score: null,
        pros: [
          'Limits how many users are affected if something goes wrong.',
          'Can be prepared quickly and in parallel with the fix.'
        ],
        cons: [
          'Does not remove the root cause; use it alongside a fix strategy.'
        ]
      }
    : {
        ...unavailable(
          'containment',
          'Contain the impact during rollout',
          'The blast radius and historical risk are not high enough to require a staged rollout.'
        ),
        kind: 'complement'
      });


  // Ranking and recommendation.

  const ranked = strategies
    .filter(item => item.kind === 'fix' && item.available)
    .sort((left, right) =>
      right.score - left.score ||
      right.historyBackedRatio - left.historyBackedRatio
    );

  ranked.forEach((item, index) => {
    item.rank = index + 1;
  });

  const recommended = ranked[0] || null;

  const containment = strategies.find(item => item.id === 'containment');

  for (const item of strategies) {
    item.recommended = Boolean(
      (recommended && item.id === recommended.id) ||
      (item.id === 'containment' && item.available)
    );
    if (item.rank === undefined) item.rank = null;
  }


  let rationale;

  if (recommended) {

    const runnerUp = ranked[1];

    rationale =
      `${recommended.name} scores highest (${recommended.score}): ` +
      `${Math.round(recommended.historyBackedRatio * 100)}% of the failure mechanisms are covered by a previous fix, ` +
      `confidence is ${recommended.confidence} and effort is ${recommended.effort}.` +
      (runnerUp ? ` Next best: ${runnerUp.name} (${runnerUp.score}).` : '') +
      (containment?.available ? ' Contain the impact during rollout alongside it.' : '');

  } else if (containment?.available) {

    rationale = `${noMechanisms} Because the impact is high, contain it during rollout.`;

  } else {

    rationale = noMechanisms;

  }


  return {
    strategies,
    recommendedStrategyId: recommended?.id || (containment?.available ? 'containment' : null),
    rationale
  };

}
