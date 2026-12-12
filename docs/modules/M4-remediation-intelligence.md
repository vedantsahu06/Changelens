# M4 — Remediation Intelligence

Answers: **"What should we do about the risks of this change, and in what order?"**

M4 turns the findings of M1 (Blast Radius), M2 (Incident Memory) and, when
available, M3 (Change Governance) into a prioritised, evidence-backed
mitigation plan. It compares remediation strategies, ranks previous fixes,
and drafts a plan that an engineer reviews and approves. It never approves
plans, creates Jira work or makes release decisions.

## Files

| Path | Purpose |
| --- | --- |
| `src/modules/remediation/index.js` | Public interface (`analyzeRemediation`). |
| `config/remediation.config.js` | Severity weights, priority thresholds, effort, safeguard and containment playbooks. |
| `services/module-inputs.service.js` | Input checks (M1, M2 required; M3 optional). |
| `services/risk-register.service.js` | Normalised risks from upstream findings and gaps. |
| `services/historical-fix.service.js` | Ranks previous fixes by compatibility; approaches to avoid. |
| `services/action-generator.service.js` | Concrete actions for every risk. |
| `services/prioritization.service.js` | P1 / P2 / P3 priorities and risk coverage. |
| `services/strategy.service.js` | Strategy comparison and recommendation. |
| `services/plan.service.js` | Draft mitigation plan (input for S1 after approval). |
| `services/graph-overlay.service.js` | Mitigation Map overlay. |
| `services/remediation.service.js` | Pipeline and contract result. |
| `services/remediation-request.service.js` | Panel/Rovo request handler (snapshot load, M2 with postmortems, orchestrator). |
| `src/resolvers/remediation.resolver.js` | `invoke('analyzeRemediation', { snapshotId })`. |
| `src/rovo/...remediation*` | Rovo action `analyze-remediation` and serializer. |

## Orchestration

`module-registry.js`: M4 depends on M0, M1, M2 and lists M3 under
`optionalDependencies`. The orchestrator runs optional dependencies first
and passes them on only when usable, so M4 works before M3 exists and picks
M3 up automatically once it is registered. The result is `partial` while
governance results are missing, with a `GOVERNANCE_UNAVAILABLE` limitation.

`runAnalysis(snapshot, { precomputed })` accepts results already computed
for the same snapshot (validated like analyzer output). The request handler
uses it to supply M2 with its Confluence postmortem search, so M2 is not
analysed twice and M4 plans from the same history the panel shows.

## Pipeline

1. **Risk register.** M1: unresolved direct/transitive blockers, dependent
   work, services, documents that mention the change, analysis gaps. M2:
   recurring patterns, previous incidents and prior failures, fixes that did
   not hold, postmortems, strong similar issues with ineffective fixes,
   downstream work, open related bugs, coverage gaps, and one risk per
   failure mechanism M2 asks to guard against (unless a recurrence alert
   already is that risk), so one past failure with several mechanisms
   counts as several risks. M3: findings and `data.obligations` that are not
   satisfied. Each risk keeps its source finding, severity and evidence.
2. **Previous fixes.** Compatibility = 35% relevance + 25% mechanism
   coverage + 20% verification (merged PR > linked PR > written fix) + 20%
   technology overlap, −0.3 if the problem recurred or the fix was
   superseded. A fix covers the mechanisms its record shares with the
   change plus those its own fix statement names ("added idempotency key"
   covers duplicate processing). Verdicts: recommended, usable with care, insufficient detail,
   not applicable, avoid.
3. **Actions.** Resolve/confirm blockers, coordinate with dependent work,
   confirm possibly affected services and unknown tiers, review documents,
   reuse proven fixes, M2 prevention checks as tests (status from connected
   work), playbook safeguards for uncovered mechanisms, root-cause reviews
   for fixes that did not hold, quoted postmortem lessons, triage of open
   bugs, governance obligations, manual checks for evidence gaps, and
   containment (staged rollout, rollback, monitoring) when impact or
   historical risk is high. Every risk gets at least one action. Owners are
   suggested from Jira assignees M1 collected.
4. **Priorities.** Score = worst mitigated risk weight (unknown 40 > low 20)
   + extra risks + direct blocker + removes the cause + hidden risk +
   historical support + effort; containment −10. P1 ≥ 85 (or direct blocker
   or critical risk), P2 ≥ 40, else P3. Work done by connected Jira issues
   marks an action `done` and its risk `addressed` (still to be verified).
   Each action has a `phase`: rollout and monitoring are `during-release`
   (worded "during rollout", never "before release"), other P3 work is
   `after-release`. Ranks follow phase, then priority, then score.
5. **Strategies.** proven-fix (M2 reuse), adapted-fix (M2 adapt, safeguards
   for the rest), new-safeguards (playbook), containment (complement, never
   ranked). Score = 45% confidence + 30% history-backed + 25% effort.
6. **Plan.** Draft, `requiresHumanApproval: true`, content-hashed ID,
   phases before release / during rollout / follow-up.

## Output (module-result contract)

* `summary`: headline, residualRisk, risk and action counts
  (`mustDoBeforeRelease` counts P1 actions before release only;
  `mustDoDuringRollout` the required rollout steps), top actions,
  recommended strategy, plan ID.
* `findings`: the recommended strategy plus one finding per open action.
* `graphOverlay`: risky entities with `mitigation` annotations (`nodeId`,
  label "N risks · M actions", `riskCount`, action IDs). Release-wide
  containment is not counted on a node; the root carries the plan
  annotation.
* `evidence`: rationale per action, historical fix evaluations, and the
  cited M1/M2 evidence.
* `data`: risks, actions, strategies, historicalFixes, approachesToAvoid,
  mitigationPlan, coverageMatrix, inputs.

## Panel and Rovo

* Overview: "Recommended mitigations" card (top actions, remaining risk).
* Graph: "Mitigation Map" view.
* Evidence: "Mitigation Plan" section (strategies, phased actions with
  rationale, previous fixes, approaches to avoid, risk coverage).
* Rovo: `analyze-remediation` (function `rovo-remedy-handler`); the
  serializer sends plain wording only.

## For M3, M5 and S1

* M3: M4 reads only the contract — `findings` (severity, title,
  recommendation, owner `{accountId, displayName}`, completionCriteria,
  status) and optional `data.obligations` with the same fields. Satisfied
  statuses (`satisfied`, `done`, `approved`, …) are skipped.
* M5: builds one release condition per entry of `data.risks` (with
  `status`, `actionIds`) and gates it by the actions' `priority.level`,
  `phase` and `status`; it reports `summary.mustDoBeforeRelease` as the
  must-do count. See `docs/modules/M5-release-confidence.md`.
* S1: consumes `data.mitigationPlan` after a human approves it.
