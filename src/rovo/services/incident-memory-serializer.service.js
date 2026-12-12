/**
 * Serialises an M2 — Incident Memory result for the Rovo agent.
 *
 * The full module result can be large and contains internal identifiers
 * (graph node IDs, logical knowledge nodes, snapshot identity). Rovo only
 * needs the evidence-backed conclusions, so this serializer keeps a
 * bounded, explanation-friendly subset and adds interpretation guidance
 * so the agent does not overstate inferred relationships.
 */

// Plain wording for the fix strategy. The internal mode names (reuse,
// adapt, generate) are not sent to Rovo, because Rovo quoted "generate"
// as if ChangeLens would generate a solution.
const STRATEGY_WORDING = {
  reuse: 'A previous fix can be reused',
  adapt: 'Previous fixes can be adapted and combined',
  generate: 'No previous fix applies'
};


// Plain wording for risk levels. Internal values such as "none-detected"
// were quoted verbatim by Rovo.
const RISK_WORDING = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Low (informational only)',
  'none-detected': 'None found',
  unknown: 'Unknown (some sources could not be checked)'
};

const RISK_FIELDS = ['historicalRisk', 'relatedRisk', 'overallRisk'];


const LIMITS = {
  findings: 12,
  matches: 8,
  checks: 8,
  actions: 6,
  postmortems: 5,
  text: 400
};


function clip(value) {

  if (typeof value !== 'string') return value ?? null;

  return value.length > LIMITS.text
    ? `${value.slice(0, LIMITS.text - 1)}…`
    : value;

}


export function serializeIncidentMemoryForRovo(result) {

  const data = result?.data || {};

  return {

    module: 'M2',

    name: 'Incident Memory',

    status: result?.status || 'unknown',

    summary: (() => {
      const { resolutionStrategy, ...summary } = result?.summary || {};

      for (const field of RISK_FIELDS) {
        if (typeof summary[field] === 'string') {
          summary[field] = RISK_WORDING[summary[field]] || summary[field];
        }
      }

      return resolutionStrategy
        ? { ...summary, previousFixes: STRATEGY_WORDING[resolutionStrategy] || resolutionStrategy }
        : summary;
    })(),

    findings: (result?.findings || [])
      .slice(0, LIMITS.findings)
      .map(finding => ({
        title: clip(finding.title),
        severity: finding.severity,
        category: finding.category,
        description: clip(finding.description),
        recommendation: clip(finding.recommendation),
        relationship: finding.relationship,
        cautions: (finding.cautions || []).map(clip)
      })),

    preventionChecks: (data.preventionChecks || [])
      .slice(0, LIMITS.checks)
      .map(check => ({
        title: check.title,
        check: clip(check.check),
        expectedEvidence: clip(check.expectedEvidence),
        priority: check.priority,
        basedOn: check.sourceRecordKeys,
        connectedWorkStatus: check.coverage?.status,
        connectedWork: (check.coverage?.workItems || []).map(item => item.key)
      })),

    documentedLessons: (data.documentedPreventionActions || [])
      .slice(0, LIMITS.actions)
      .map(action => ({
        text: clip(action.text),
        source: action.sourceId,
        sourceType: action.sourceType
      })),

    historicalRecords: (data.historicalMatches || [])
      .slice(0, LIMITS.matches)
      .map(match => ({
        key: match.key,
        type: match.recordType,
        relationship: match.relationship,
        // HISTORICAL = existed before the change. DOWNSTREAM = the change
        // blocks or causes it. OPEN_RELATED = raised after the change.
        recordClass: match.recordClass || 'HISTORICAL',
        timing: match.timing || 'unknown',
        jiraLink: match.linkRelationship || null,
        createdAt: match.createdAt || null,
        ageDays: match.ageDays ?? null,
        summary: clip(match.summary),
        status: match.status,
        resolution: match.resolution,
        fixEffectiveness: match.fixEffectiveness,
        relevanceScore: match.relevanceScore,
        relevanceTier: match.relevanceTier,
        reasons: (match.reasons || []).map(clip),
        cautions: (match.cautions || []).map(clip),
        rootCause: clip(match.rootCauseStatement),
        recordedFix: clip(match.fixStatement)
      })),

    rootCausePatterns: (data.rootCausePatterns || []).map(pattern => ({
      mechanism: pattern.label,
      occurrences: pattern.occurrences,
      records: pattern.recordKeys,
      presentInChange: pattern.presentInChange,
      detection: pattern.detection
    })),

    recurrencesAfterFix: (data.recurrencesAfterFix || []).map(item => ({
      recurred: item.laterKey,
      afterFixOf: item.earlierKey,
      sharedMechanisms: item.sharedMechanisms
    })),

    postmortems: (data.postmortems || [])
      .slice(0, LIMITS.postmortems)
      .map(postmortem => ({
        title: clip(postmortem.title),
        relevance: postmortem.relevance,
        documents: postmortem.mentionedRecordKeys,
        rootCause: clip(postmortem.rootCauseStatement),
        lessons: (postmortem.lessons || []).map(clip),
        url: postmortem.webUrl || null
      })),

    previousFixes: data.resolutionStrategy
      ? {
          conclusion:
            STRATEGY_WORDING[data.resolutionStrategy.mode] ||
            data.resolutionStrategy.mode,
          rationale: clip(data.resolutionStrategy.rationale),
          references: data.resolutionStrategy.references.map(reference => ({
            key: reference.key,
            recordedFix: clip(reference.fixStatement),
            resolution: reference.resolution
          })),
          notCoveredByHistory: data.resolutionStrategy.uncoveredMechanisms,
          cautions: (data.resolutionStrategy.cautions || []).map(clip)
        }
      : null,

    limitations: (result?.limitations || []).map(clip),

    interpretationGuidance: [
      'Only records with recordClass HISTORICAL existed before the change; call only those previous incidents or prior failures.',
      'DOWNSTREAM records are work this change blocks or causes; describe them as downstream risk, never as past failures.',
      'OPEN_RELATED records were raised after the change; describe them as open related issues, never as history.',
      'Relevance scores rank historical records; they are not probabilities.',
      'INFERRED records are not linked in Jira; similarity does not prove causality.',
      'Failure mechanisms and recurrences are inferred from recorded text and dates.',
      'Missing records or sources are not evidence that no risk exists.',
      'previousFixes is reference material, not an approved remediation. Quote its conclusion in plain words; never describe it as a strategy mode.'
    ]

  };

}
