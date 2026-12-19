import test from 'node:test';
import assert from 'node:assert/strict';

import {
  runAnalysis
} from '../src/orchestrator/analysis.orchestrator.js';
import {
  validateModuleResult
} from '../src/shared/contracts/module-result.js';
import {
  buildChangeProfile
} from '../src/modules/incident-memory/services/record-extraction.service.js';
import {
  scoreRecord
} from '../src/modules/incident-memory/services/similarity.service.js';
import {
  evaluatePolicies
} from '../src/modules/governance/services/policy-engine.service.js';
import {
  normalizePolicy
} from '../src/modules/governance/services/policy.service.js';
import {
  RULES
} from '../src/modules/governance/index.js';
import {
  governanceSnapshot,
  governanceM1,
  governanceM2,
  NOW
} from './fixtures/governance-inputs.mjs';
import {
  buildApprovedPlan
} from '../src/modules/mitigation-management/services/plan-model.service.js';
import {
  buildTrackerItems
} from '../src/modules/mitigation-management/services/mitigation.service.js';
import {
  buildVerificationItems
} from '../src/modules/verification/services/verification.service.js';
import {
  buildRetainedEntry
} from '../src/modules/knowledge-retention/services/knowledge-model.service.js';
import {
  buildSnapshotWithCode,
  buildCodeContext
} from './fixtures/code-intelligence.fixture.mjs';


test('M1-M5 consume code context additively and keep contracts valid', () => {
  const snapshot = buildSnapshotWithCode();
  const analysis = runAnalysis(snapshot);

  for (const id of ['M1', 'M2', 'M3', 'M4', 'M5']) {
    const result = analysis.modules[id];
    assert.ok(['completed', 'partial'].includes(result.status), `${id}: ${result.status}`);
    assert.equal(validateModuleResult(result).valid, true, id);
  }

  const m1 = analysis.modules.M1;
  assert.equal(m1.data.codeImpact.changedFiles[0].path, 'src/auth.js');
  assert.equal(m1.data.codeImpact.changedSymbols[0].name, 'loginHandler');
  assert.ok(m1.data.codeImpact.directDependencies.some(dep => dep.targetPath === 'src/helper.js'));
  assert.equal(m1.summary.footprint.changedCodeFiles, 1);
  assert.equal(m1.summary.footprint.changedSymbols, 1);
  assert.equal(m1.summary.footprint.codeFindings, 2);
  assert.ok(m1.evidence.some(item => item.source === 'bitbucket'));
  assert.ok(m1.findings.some(finding => finding.id === 'm1:code-impact:changed-files'));
  assert.equal(m1.limitations.some(item => item.code === 'CODE_CONTEXT_PARTIAL'), false);

  const m2 = analysis.modules.M2;
  assert.equal(m2.data.codeFootprint.changedFiles[0], 'src/auth.js');
  assert.ok(m2.data.codeFootprint.changedSymbols.includes('loginHandler'));
  assert.ok(m2.data.codeFootprint.historicalIssueKeys.includes('CL-3'));
  assert.ok(m2.evidence.some(item => item.id === 'evidence:code:file:auth'));
  assert.ok(m2.findings.some(finding => finding.id === 'M2:code-context'));
  assert.ok(m2.limitations.some(message => /merged historical pull request/i.test(message)));

  const m4 = analysis.modules.M4;
  const codeRisks = m4.data.risks.filter(risk => risk.category === 'code-risk');
  assert.equal(codeRisks.length, 2);
  assert.ok(codeRisks.every(risk => risk.source === 'M0'));
  const codeActions = m4.data.actions.filter(action => action.id.includes(':code-risk:'));
  assert.equal(codeActions.length, 2);
  const secretAction = codeActions.find(action => action.id.includes('secret-exposure-detected'));
  assert.match(secretAction.title, /secret/i);
  assert.ok(secretAction.steps.some(step => /loginHandler/.test(step)));
  assert.ok(secretAction.steps.some(step => /src\/auth\.js/.test(step)));
  assert.equal(secretAction.priority.level, 'P1');
  assert.ok(secretAction.evidenceRefs.some(ref => ref.startsWith('evidence:code:')));
  assert.ok(secretAction.entityIds.some(id => id.startsWith('source-file:')));
  assert.equal(m4.data.risks.some(risk => risk.source === 'M3' && risk.category === 'code-risk'), false);
  assert.ok(m4.evidence.some(item => item.origin === 'M0' && item.id.startsWith('evidence:code:')));
  assert.ok(m4.data.codeFootprint.changedFiles.some(file => file.path === 'src/auth.js'));

  const m5 = analysis.modules.M5;
  assert.equal(m5.summary.codeFootprint.changedFiles, 1);
  assert.equal(m5.summary.codeFootprint.risksInConditions, 2);
  const codeConditions = m5.data.conditions.filter(condition => condition.category === 'code-risk');
  assert.equal(codeConditions.length, 2);
  assert.equal(new Set(codeConditions.map(condition => condition.riskId)).size, 2);
  for (const risk of codeRisks) {
    assert.equal(m5.data.conditions.filter(condition => condition.riskId === risk.id).length, 1);
  }
});


test('M2 profile and similarity use code history and code terms without inventing matches', () => {
  const snapshot = buildSnapshotWithCode();
  const change = buildChangeProfile(snapshot);

  assert.equal(change.codeFootprint.provider, 'bitbucket');
  assert.deepEqual(change.codeFootprint.changedFiles, ['src/auth.js']);
  assert.ok(change.codeFootprint.changedSymbols.includes('loginHandler'));
  assert.equal(change.codeHistoricalIssueKeys.has('CL-3'), true);
  assert.ok([...change.tokens].some(token => token.includes('auth')));

  const fakeRecord = {
    key: 'CL-3',
    terms: new Map(),
    summaryTerms: new Map(),
    tokens: [],
    mechanisms: [],
    technologies: [],
    labels: [],
    components: [],
    serviceIds: [],
    linkedIssueKeys: [],
    relationship: 'INFERRED',
    recordClass: 'HISTORICAL',
    fixEffectiveness: 'unknown'
  };
  const scored = scoreRecord(change, fakeRecord);
  assert.ok(scored.dimensions.graph >= 0.65);
  assert.ok(scored.reasons.some(reason => /Historical Bitbucket code comparison/i.test(reason)));
});


test('M3 creates deduplicated code-risk obligations and recognises code-only changes', () => {
  const base = buildSnapshotWithCode();
  const duplicateFindings = [
    ...base.context.codeContext.findings,
    {
      ...base.context.codeContext.findings[0],
      id: 'code-risk:authentication_code_changed:auth:duplicate',
      description: 'Duplicate finding for the same rule and file.'
    }
  ];
  const snapshot = buildSnapshotWithCode({
    codeContext: buildCodeContext({ findings: duplicateFindings })
  });
  const m1 = {
    module: 'M1',
    status: 'completed',
    snapshotId: 'snap',
    data: {
      blockers: [],
      services: [],
      footprint: { pullRequests: [], documents: [] },
      stakeholders: []
    },
    findings: [],
    evidence: [],
    limitations: []
  };
  const evaluation = evaluatePolicies({
    snapshot,
    m1,
    m2: null,
    policy: normalizePolicy(null).policy,
    now: NOW
  });

  const codeRequirements = evaluation.requirements.filter(item =>
    item.ruleKey === RULES.CODE_RISK_REVIEW
  );
  assert.equal(codeRequirements.length, 2);
  const authRequirement = codeRequirements.find(item => item.facts.codeRuleId === 'AUTHENTICATION_CODE_CHANGED');
  assert.equal(authRequirement.facts.findings.length, 2);
  assert.ok(authRequirement.evidenceRefs.includes('evidence:code:file:auth'));
  assert.equal(authRequirement.basis, 'observed');
  assert.equal(authRequirement.sourceModule, 'M0');
  assert.equal(authRequirement.sourceFindingIds.length, 2);
  assert.equal(evaluation.rules.CODE_RISK_REVIEW.status, 'evaluated');
  assert.equal(evaluation.rules.CODE_RISK_REVIEW.requirements, 2);

  // Ticket has no PR link, but codeContext.changedFiles makes it a code change.
  const governance = governanceSnapshot();
  governance.context.developmentContext = { status: 'collected', pullRequests: [], repositories: [] };
  governance.context.codeContext = buildCodeContext();
  const govM1 = governanceM1();
  govM1.data.footprint.pullRequests = [];
  const validation = evaluatePolicies({
    snapshot: governance,
    m1: govM1,
    m2: governanceM2(),
    policy: normalizePolicy(null).policy,
    now: NOW
  });
  const validationRequirement = validation.requirements.find(item =>
    item.ruleKey === RULES.MISSING_VALIDATION_EVIDENCE &&
    item.facts.validationId === 'code-change-tests'
  );
  assert.ok(validationRequirement);
  assert.equal(validationRequirement.facts.changedCodeFiles, 1);
  assert.match(validationRequirement.description, /changed code file/);
  assert.equal(validation.rules.CODE_RISK_REVIEW.status, 'evaluated');
});


test('S1, S2 and S3 preserve code evidence and entity references', () => {
  const analysis = runAnalysis(buildSnapshotWithCode());
  const m4 = analysis.modules.M4;
  const now = '2026-12-19T00:00:00.000Z';
  const record = buildApprovedPlan({
    m4,
    issueKey: 'CL-1',
    actor: 'approver-1',
    now
  });

  const codeItem = record.items.find(item => item.actionId.includes(':code-risk:'));
  assert.ok(codeItem);
  assert.ok(codeItem.evidenceRefs.some(ref => ref.startsWith('evidence:code:')));
  assert.ok(codeItem.entityIds.some(id => id.startsWith('source-file:')));

  const trackerItems = buildTrackerItems({
    record,
    work: {},
    m4,
    nowIso: now
  });
  const trackerCode = trackerItems.find(item => item.actionId === codeItem.actionId);
  assert.deepEqual(trackerCode.evidenceRefs, codeItem.evidenceRefs);
  assert.deepEqual(trackerCode.entityIds, codeItem.entityIds);

  const verificationItems = buildVerificationItems({
    s1: { data: { items: trackerItems } },
    state: { items: {}, proofStatus: {}, record: { entries: {} }, work: {} }
  });
  const verificationCode = verificationItems.find(item => item.actionId === codeItem.actionId);
  assert.ok(verificationCode);
  assert.deepEqual(verificationCode.evidenceRefs, codeItem.evidenceRefs);
  assert.deepEqual(verificationCode.entityIds, codeItem.entityIds);

  const retained = buildRetainedEntry({
    issueKey: 'CL-1',
    issueSummary: 'Change',
    item: {
      ...trackerCode,
      work: { issueKey: 'CL-99' },
      owner: { accountId: 'approver-1' }
    },
    derived: { attempt: { id: 'attempt-1', at: now, by: { accountId: 'verifier-1' }, proofs: [] } },
    attempt: { id: 'attempt-1', at: now, by: { accountId: 'verifier-1' }, proofs: [] },
    lesson: 'Verify code risk mitigation with proof.',
    actor: { accountId: 'verifier-1' },
    nowIso: now
  });
  assert.deepEqual(retained.evidenceRefs, codeItem.evidenceRefs);
  assert.deepEqual(retained.entityIds, codeItem.entityIds);
  assert.ok(retained.actionId.includes(':code-risk:'));
});
