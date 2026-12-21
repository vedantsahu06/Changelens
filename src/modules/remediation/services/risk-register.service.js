/**
 * Risk register for M4 — Remediation Intelligence.
 *
 * Collects every risk that the upstream modules identified into one
 * normalised list, so each risk can be mapped to mitigation actions and
 * tracked until it is addressed. M4 does not invent risks: each entry
 * points back to the upstream finding (or limitation) it came from, keeps
 * that finding's severity, and carries its evidence references and graph
 * entities.
 *
 * Risk shape:
 *   {
 *     id, source ('M1' | 'M2' | 'M3'), sourceFindingId, category,
 *     severity, title, description, entityIds, evidenceRefs,
 *     // optional, category specific:
 *     issueKey, mechanism, recordKeys, documentId, serviceId, ...
 *   }
 */

import {
  isUsable
} from './module-inputs.service.js';

import {
  LIMITS,
  SEVERITY_ORDER
} from '../config/remediation.config.js';

import {
  codeSourceFileNodeId
} from '../../code-intelligence/services/graph-overlay.service.js';

const M2_ISSUE_REF = /^M2:evidence:issue:(.+)$/;


function unique(values) {

  return [...new Set(values.filter(value => value !== null && value !== undefined && value !== ''))];

}


function issueKeysFromRefs(refs) {

  return unique((refs || []).map(ref => String(ref).match(M2_ISSUE_REF)?.[1]));

}


/**
 * Plain message of a limitation, which may be a string (M2) or an object
 * with a message (M1, orchestrator).
 */
export function limitationMessage(limitation) {

  if (typeof limitation === 'string') return limitation;

  return limitation?.message || null;

}


// M2 limitations that describe how the analysis works rather than a
// missing source. They are not evidence gaps.
const NON_GAP_LIMITATIONS = [
  /semantic similarity/i,
  /additional relevant records were omitted/i,
  /referenced entities are not present in the context graph/i
];

const M1_HANDLED_LIMITATIONS = new Set([
  'GRAPH_REFERENCE_MISSING',
  'SERVICE_TIER_UNAVAILABLE'
]);

const GAP_WORDING = /unavailable|could not|failed|not available|incomplete|missing|denied|not connected/i;


function isEvidenceGap(message) {

  return Boolean(message) &&
    GAP_WORDING.test(message) &&
    !NON_GAP_LIMITATIONS.some(pattern => pattern.test(message));

}


// ---------------------------------------------------------------------
// M1 — Blast Radius
// ---------------------------------------------------------------------

function collectBlastRadiusRisks(m1, risks) {

  const data = m1.data || {};

  const blockers = new Map((data.blockers || []).map(item => [item.key, item]));

  const dependents = new Map((data.dependents || []).map(item => [item.key, item]));

  const services = new Map((data.services || []).map(item => [item.id, item]));


  for (const finding of m1.findings || []) {

    const base = {
      source: 'M1',
      sourceFindingId: finding.id,
      severity: finding.severity,
      title: finding.title,
      description: finding.description || null,
      classification: finding.classification || null,
      entityIds: unique(finding.entityIds || []),
      evidenceRefs: unique(finding.evidenceRefs || [])
    };

    switch (finding.category) {

      case 'direct-blocker':
      case 'transitive-blocker': {

        const key = finding.id.replace(/^m1:prerequisite:/, '');

        const blocker = blockers.get(key);

        // A resolved blocker is not a risk any more.
        if (!blocker || blocker.state === 'resolved' || finding.severity === 'informational') {
          break;
        }

        risks.push({
          ...base,
          id: `M4:risk:blocker:${key}`,
          category: 'blocker',
          direct: finding.category === 'direct-blocker',
          issueKey: key,
          issue: blocker
        });

        break;

      }

      case 'direct-dependent':
      case 'transitive-dependent': {

        const key = finding.id.replace(/^m1:dependent:/, '');

        const dependent = dependents.get(key);

        if (!dependent || dependent.state === 'resolved' || finding.severity === 'informational') {
          break;
        }

        risks.push({
          ...base,
          id: `M4:risk:dependent:${key}`,
          category: 'dependent',
          direct: finding.category === 'direct-dependent',
          issueKey: key,
          issue: dependent
        });

        break;

      }

      case 'service':
      case 'dependent-service': {

        const serviceId = finding.id.replace(/^m1:service:/, '');

        const service = services.get(serviceId);

        if (!service || finding.severity === 'informational') break;

        risks.push({
          ...base,
          id: `M4:risk:service:${serviceId}`,
          category: 'service',
          serviceId,
          service
        });

        break;

      }

      case 'documentation': {

        // Documents that explicitly mention the change may describe the
        // behaviour that is about to change (runbooks, designs).
        for (const document of (data.footprint?.documents || []).slice(0, LIMITS.maxDocumentationActions)) {

          risks.push({
            ...base,
            id: `M4:risk:documentation:${document.id}`,
            category: 'documentation',
            severity: 'low',
            title: `Documentation may describe the old behaviour: ${document.title || 'Untitled page'}`,
            description: 'This page mentions the change. If the change alters behaviour, the page can become outdated.',
            entityIds: unique([document.nodeId]),
            documentId: document.id,
            document
          });

        }

        break;

      }

      default:
        // Code footprint, components and releases describe the change;
        // they are not risks on their own.
        break;

    }

  }


  // Gaps M4 handles elsewhere (unknown service tiers get their own
  // actions) or that only affect the graph drawing are left out.
  const gaps = (m1.limitations || [])
    .filter(item => !M1_HANDLED_LIMITATIONS.has(item?.code))
    .map(limitationMessage)
    .filter(Boolean);

  if (gaps.length > 0) {

    risks.push({
      id: 'M4:risk:evidence-gap:M1',
      source: 'M1',
      sourceFindingId: null,
      category: 'evidence-gap',
      severity: 'unknown',
      title: 'Parts of the blast radius could not be verified',
      description: gaps.join(' '),
      gaps,
      entityIds: [],
      evidenceRefs: []
    });

  }

}


// ---------------------------------------------------------------------
// M2 — Incident Memory
// ---------------------------------------------------------------------

function collectIncidentMemoryRisks(m2, risks) {

  const data = m2.data || {};

  const matches = new Map((data.historicalMatches || []).map(match => [match.key, match]));

  let hasCoverageGap = false;


  for (const finding of m2.findings || []) {

    const recordKeys = issueKeysFromRefs(finding.evidenceRefs);

    const base = {
      source: 'M2',
      sourceFindingId: finding.id,
      severity: finding.severity,
      title: finding.title,
      description: finding.description || null,
      recommendation: finding.recommendation || null,
      relationship: finding.relationship || null,
      preventionCheckIds: finding.preventionCheckIds || [],
      entityIds: unique(finding.graphNodeIds || []),
      evidenceRefs: unique(finding.evidenceRefs || []),
      recordKeys
    };

    switch (finding.category) {

      case 'recurrence-alert':
        risks.push({
          ...base,
          id: `M4:risk:recurring:${finding.id.replace(/^M2:recurrence:/, '')}`,
          category: 'recurring-failure',
          mechanism: finding.id.replace(/^M2:recurrence:/, '')
        });
        break;

      case 'previous-incident':
      case 'prior-failure': {
        const key = finding.id.replace(/^M2:(previous-incident|prior-failure):/, '');
        risks.push({
          ...base,
          id: `M4:risk:history:${key}`,
          category: 'historical-failure',
          issueKey: key,
          match: matches.get(key) || null
        });
        break;
      }

      case 'recurrence-after-fix': {
        const [laterKey, earlierKey] = finding.id
          .replace(/^M2:recurred-after-fix:/, '')
          .split(':');
        risks.push({
          ...base,
          id: `M4:risk:fix-regression:${laterKey}:${earlierKey}`,
          category: 'fix-regression',
          laterKey,
          earlierKey
        });
        break;
      }

      case 'relevant-postmortem': {
        const documentId = finding.id.replace(/^M2:postmortem:/, '');
        risks.push({
          ...base,
          id: `M4:risk:postmortem:${documentId}`,
          category: 'postmortem',
          documentId,
          postmortem: (data.postmortems || []).find(item => String(item.id) === documentId) || null
        });
        break;
      }

      case 'similar-historical-issue': {
        // Informational similar issues were fixed effectively; they are
        // context, not a risk to mitigate.
        if (finding.severity === 'informational') break;
        const key = finding.id.replace(/^M2:similar-issue:/, '');
        risks.push({
          ...base,
          id: `M4:risk:similar:${key}`,
          category: 'similar-history',
          issueKey: key,
          match: matches.get(key) || null
        });
        break;
      }

      case 'verified-outcome': {
        // Retained verified outcomes from S3 are opportunities to reuse a
        // proven mitigation, not a failure. They are kept as low risks so
        // the plan includes a concrete action to review and reuse them.
        risks.push({
          ...base,
          id: 'M4:risk:verified-outcome',
          category: 'verified-outcome',
          severity: 'low',
          mechanisms: unique((data.verifiedOutcomes || []).flatMap(outcome => outcome.mechanisms || [])),
          outcomeIds: (data.verifiedOutcomes || []).map(outcome => outcome.id)
        });
        break;
      }

      case 'downstream-risk':
      case 'open-related-bug': {
        const key = finding.id.replace(/^M2:(downstream-risk|open-related-bug):/, '');
        risks.push({
          ...base,
          id: `M4:risk:${finding.category === 'downstream-risk' ? 'downstream' : 'open-bug'}:${key}`,
          category: finding.category === 'downstream-risk' ? 'downstream' : 'open-related-bug',
          issueKey: key,
          match: matches.get(key) || null
        });
        break;
      }

      case 'coverage-gap':
        hasCoverageGap = true;
        risks.push({
          ...base,
          id: `M4:risk:evidence-gap:${finding.id.replace(/^M2:coverage:/, '')}`,
          category: 'evidence-gap',
          severity: 'unknown',
          gaps: [finding.description].filter(Boolean)
        });
        break;

      default:
        break;

    }

  }


  // Source gaps that M2 reported only as limitations.

  const gaps = (m2.limitations || [])
    .map(limitationMessage)
    .filter(isEvidenceGap);

  if (gaps.length > 0 && !hasCoverageGap) {

    risks.push({
      id: 'M4:risk:evidence-gap:M2',
      source: 'M2',
      sourceFindingId: null,
      category: 'evidence-gap',
      severity: 'unknown',
      title: 'Parts of the incident history could not be checked',
      description: gaps.join(' '),
      gaps,
      entityIds: [],
      evidenceRefs: []
    });

  }


  // Every failure mechanism history asks to guard against is its own
  // risk, so the register counts what the plan actually addresses (one
  // past failure can carry several mechanisms). A recurrence alert for the
  // same mechanism already is that risk.

  for (const check of data.preventionChecks || []) {

    const attached = risks.some(risk =>
      risk.source === 'M2' &&
      risk.category === 'recurring-failure' &&
      risk.mechanism === check.mechanism
    );

    if (attached) continue;

    const label = String(check.mechanismLabel || check.mechanism);

    const records = (check.sourceRecordKeys || []).slice(0, 3);

    const seenIn = records.length > 0 ? ` (seen in ${records.join(', ')})` : '';

    risks.push({
      id: `M4:risk:unverified-safeguard:${check.mechanism}`,
      source: 'M2',
      sourceFindingId: check.id,
      category: 'unverified-safeguard',
      severity: check.priority === 'high' ? 'high' : check.priority === 'medium' ? 'medium' : 'low',
      title: check.hiddenRisk
        ? `Hidden risk: ${label.toLowerCase()} could repeat${seenIn}`
        : `${label} failed before${seenIn}`,
      description: check.hiddenRisk
        ? `Past root causes name ${label.toLowerCase()}, although this change does not mention it.`
        : `History involving ${label.toLowerCase()} shows this needs a verified safeguard.`,
      mechanism: check.mechanism,
      hiddenRisk: Boolean(check.hiddenRisk),
      preventionCheckIds: [check.id],
      recordKeys: check.sourceRecordKeys || [],
      entityIds: unique((check.sourceRecordKeys || []).map(key => `issue:${key}`)),
      evidenceRefs: unique(check.evidenceRefs || [])
    });

  }

}


// ---------------------------------------------------------------------
// M3 — Change Governance (optional)
// ---------------------------------------------------------------------

// Obligation states that mean nothing is left to do.
const SATISFIED_STATES = new Set([
  'satisfied',
  'complete',
  'completed',
  'done',
  'passed',
  'met',
  'approved',
  'not-required',
  'not_applicable',
  'not-applicable'
]);


/**
 * Reads M3 output through the shared contract only (findings plus an
 * optional data.obligations list), so M4 does not depend on M3's
 * internal structure.
 */
function collectGovernanceRisks(m3, risks) {

  const seen = new Set();

  for (const finding of m3.findings || []) {

    if (!finding?.id || finding.severity === 'informational') continue;

    // M4 reads Bitbucket code risks directly from the M0 code context
    // (collectCodeRisks). Skipping M3's code-risk mirror here avoids two
    // mitigation actions and two release conditions for the same finding.
    if (finding.category === 'code-risk' || finding.ruleKey === 'CODE_RISK_REVIEW') continue;

    if (SATISFIED_STATES.has(String(finding.status || '').toLowerCase())) continue;

    seen.add(finding.id);

    risks.push({
      id: `M4:risk:governance:${finding.id}`,
      source: 'M3',
      sourceFindingId: finding.id,
      category: 'governance',
      severity: finding.severity,
      title: finding.title,
      description: finding.description || null,
      recommendation: finding.recommendation || null,
      owner: finding.owner || null,
      completionCriteria: finding.completionCriteria || finding.definitionOfDone || null,
      entityIds: unique(finding.graphNodeIds || finding.entityIds || []),
      evidenceRefs: unique(finding.evidenceRefs || [])
    });

  }

  for (const obligation of m3.data?.obligations || []) {

    if (!obligation?.id || seen.has(obligation.id)) continue;

    if (obligation.category === 'code-risk' || obligation.ruleKey === 'CODE_RISK_REVIEW') continue;

    if (SATISFIED_STATES.has(String(obligation.status || '').toLowerCase())) continue;

    risks.push({
      id: `M4:risk:governance:${obligation.id}`,
      source: 'M3',
      sourceFindingId: obligation.id,
      category: 'governance',
      severity: obligation.severity || 'medium',
      title: obligation.title || 'Governance obligation',
      description: obligation.description || null,
      recommendation: obligation.recommendation || null,
      owner: obligation.owner || null,
      completionCriteria: obligation.completionCriteria || obligation.definitionOfDone || null,
      entityIds: unique(obligation.graphNodeIds || obligation.entityIds || []),
      evidenceRefs: unique(obligation.evidenceRefs || [])
    });

  }

}


// ---------------------------------------------------------------------
// M0 - Bitbucket Code Intelligence
// ---------------------------------------------------------------------

function normalizeCodeSeverity(value) {
  const severity = String(value || '').toLowerCase();
  return SEVERITY_ORDER.includes(severity) ? severity : 'unknown';
}


/**
 * Deterministic code findings are risks proposed for mitigation. They are
 * kept as M0-sourced risks with their file/symbol targets and code evidence
 * references so M4, M5, S1-S3 can trace them back to code intelligence.
 */
function collectCodeRisks({ snapshot, risks }) {
  const codeContext = snapshot?.context?.codeContext;

  if (!codeContext || codeContext.provider !== 'bitbucket') return;

  const seen = new Set();

  for (const finding of codeContext.findings || []) {
    if (!finding?.id) continue;
    if (seen.has(finding.id)) continue;
    seen.add(finding.id);

    const severity = normalizeCodeSeverity(finding.severity);
    if (severity === 'informational') continue;

    const ruleId = finding.ruleId || finding.category || 'CODE_RISK';
    const filePath = finding.filePath || null;
    const repositoryId = finding.repositoryId ||
      codeContext.repositories?.[0]?.id ||
      'unknown';
    const targetSymbols = [...new Set(
      (codeContext.changedSymbols || [])
        .filter(symbol => filePath && symbol.filePath === filePath)
        .map(symbol => symbol.name)
        .filter(Boolean)
    )].slice(0, 6);
    const entityIds = filePath
      ? [codeSourceFileNodeId(repositoryId, filePath)]
      : [];

    risks.push({
      id: `M4:risk:${finding.id}`,
      source: 'M0',
      sourceFindingId: finding.id,
      category: 'code-risk',
      codeRuleId: ruleId,
      severity,
      confidence: finding.confidence || null,
      title: `Code risk: ${finding.title || ruleId}`,
      description: finding.description || finding.title || ruleId,
      recommendation: finding.recommendation || null,
      filePath,
      repositoryId,
      commitHash: finding.commitHash || null,
      targetFiles: filePath ? [filePath] : [],
      targetSymbols,
      entityIds,
      evidenceRefs: unique([
        `evidence:code:finding:${finding.id}`,
        ...(finding.evidenceIds || [])
      ]),
      limitations: unique(finding.limitations || [])
    });
  }

  if (
    ['partial', 'authorization_required', 'failed'].includes(codeContext.status) ||
    codeContext.coverage?.truncated === true ||
    codeContext.coverage?.dependencyGraphComplete === false
  ) {
    risks.push({
      id: 'M4:risk:evidence-gap:CODE',
      source: 'M0',
      sourceFindingId: null,
      category: 'evidence-gap',
      severity: 'unknown',
      title: 'Bitbucket code analysis was partial',
      description: 'Bitbucket code context was incomplete, truncated or unavailable, so not every changed file or dependency could be analysed.',
      gaps: [
        codeContext.status && codeContext.status !== 'collected'
          ? `Code collection status: ${codeContext.status}.`
          : null,
        codeContext.coverage?.truncated ? 'The configured code collection limits were reached.' : null,
        codeContext.coverage?.dependencyGraphComplete === false
          ? 'Some imports could not be resolved (dynamic imports or files outside the bounded collection).'
          : null
      ].filter(Boolean),
      entityIds: [],
      evidenceRefs: []
    });
  }
}


function consolidateOverlappingRisks(risks) {
  const dependents = new Map(
    risks
      .filter(risk => risk.category === 'dependent')
      .map(risk => [risk.issueKey, risk])
  );

  const merged = new Map();

  for (const risk of risks) {
    const primary =
      risk.source === 'M2' &&
      risk.category === 'downstream' &&
      risk.match?.linkRole === 'DOWNSTREAM'
        ? dependents.get(risk.issueKey)
        : null;

    const canonical = primary || risk;
    const existing = merged.get(canonical.id) || {
      ...canonical,
      sources: [],
      sourceFindingIds: []
    };

    const rank = value => {
      const index = SEVERITY_ORDER.indexOf(value);
      return index === -1 ? Infinity : index;
    };

    merged.set(canonical.id, {
      ...existing,
      severity:
        rank(risk.severity) < rank(existing.severity)
          ? risk.severity
          : existing.severity,

      sources: unique([
        ...existing.sources,
        risk.source
      ]),

      sourceFindingIds: unique([
        ...existing.sourceFindingIds,
        risk.sourceFindingId
      ]),

      evidenceRefs: unique([
        ...existing.evidenceRefs,
        ...risk.evidenceRefs
      ]),

      entityIds: unique([
        ...existing.entityIds,
        ...risk.entityIds
      ])
    });
  }

  return [...merged.values()];
}

/**
 * Builds the risk register from the upstream module results.
 */
export function buildRiskRegister({ m1, m2, m3, snapshot = null }) {
  const risks = [];

  if (isUsable(m1)) collectBlastRadiusRisks(m1, risks);
  if (isUsable(m2)) collectIncidentMemoryRisks(m2, risks);
  if (isUsable(m3)) collectGovernanceRisks(m3, risks);
  if (snapshot) collectCodeRisks({ snapshot, risks });

  return consolidateOverlappingRisks(risks);
}
