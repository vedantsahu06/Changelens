# M5 — Release Confidence

Answers: **"Are we ready to ship?"**

M5 consolidates the results of M1 (Blast Radius), M2 (Incident Memory),
M4 (Remediation Intelligence) and, when available, M3 (Change Governance)
into an explainable, evidence-backed release-readiness verdict: **blocked**,
**conditional**, **not enough evidence** or **ready for human approval**.
It never approves, rejects or blocks a release; an authorised engineer
makes that decision.

## Files

| Path | Purpose |
| --- | --- |
| `src/modules/release-confidence/index.js` | Public interface (`analyzeReleaseConfidence`, reassessment helpers). |
| `config/release-confidence.config.js` | Dimensions and weights, severity weights, progress credit, gates, verdicts, M3 status lists. |
| `services/module-inputs.service.js` | Input checks (M1, M2, M4 required; M3 optional), target releases. |
| `services/condition.service.js` | Release conditions and gate rules. |
| `services/scoring.service.js` | Dimension completion, readiness score, verdict. |
| `services/graph-overlay.service.js` | Release Readiness overlay (remaining risk and paths). |
| `services/reassessment.service.js` | Changes since the previous assessment (pure). |
| `services/release-confidence.service.js` | Pipeline and contract result. |
| `services/release-confidence-request.service.js` | Panel/Rovo request handler (snapshot load, M2 with postmortems, one orchestrator run, reassessment). |
| `repositories/assessment.repository.js` | Last two compact assessments per user and issue (KVS, hashed scope key). |
| `src/resolvers/release-confidence.resolver.js` | `invoke('analyzeReleaseConfidence', { snapshotId })`. |
| `src/rovo/...release-confidence*` | Rovo action `assess-release-confidence` and serializer. |

## Orchestration (no duplicate runs)

`module-registry.js`: M5 depends on M0, M1, M2, M4 and lists M3 under
`optionalDependencies` (same mechanism as M4). The request handler runs M2
once through its own handler (with the Confluence postmortem search) and
then calls `runAnalysis(snapshot, { modules: ['M5'], precomputed: { M2 } })`.
In that single run the orchestrator computes M1, M3 (once registered) and
M4 exactly once and hands them to M5.

The response also carries the M4 result of that run (`remediation`). The
panel uses this one request (`useReleaseAnalysis`) for both the Mitigation
Plan and Release Confidence, so nothing is analysed twice and the plan and
the verdict always describe the same risks. `analyzeRemediation` stays for
the M4 Rovo action.

## Pipeline

1. **Conditions.** One per M4 risk (so M5's risk count is always M4's
   `risksIdentified`), plus passed checks M4 leaves out: prerequisites M1
   found resolved and M3 obligations that are satisfied. Without usable M3,
   a "Required reviews and approvals are not verified" condition is added.
2. **Gates** (first match wins):
   * `passed`: covered by completed Jira work (M4 `addressed`) or satisfied.
   * `blocker`: an open M4 action with priority P1 and phase
     `before-release` mitigates it AND the risk is serious (critical or
     high severity, or unfinished prerequisite work). A low or medium risk
     that a shared must-do action also covers is a `warning`. Every open
     must-do action still clears at least one blocker: if all its risks are
     low or medium, its most severe risk is the blocker. A required rollout
     step is not a pre-release blocker.
   * `unknown` (not verified): unknown severity, an evidence gap, or an M3
     status that says it was not checked.
   * `warning`: an open P1/P2 before-release action, or a critical/high risk.
     Areas with no conditions count as complete; the panel labels them
     "Nothing found" rather than "100%".
   * `advisory`: low risk, or only rollout / follow-up work remains.
   Progress: `open`, `in-progress`, `addressed`, `unverified`, `passed`.
3. **Score.** Dimensions and weights: impact mitigation 30, historical risk
   25, validation 25, dependencies 20. Per dimension, completion =
   Σ severity weight × progress credit / Σ severity weight (critical 100,
   high 75, medium 45, unknown 40, low 20, informational 5; credit: passed
   or addressed 1, in progress 0.25, open or unverified 0; an empty
   dimension is 100). Score = Σ weight × completion / 100. It is a weighted
   completion measure that ranks how much known work is done, **not a
   probability** of a successful release.
4. **Verdict.** invalid snapshot → `invalid`; any blocker → `blocked`; any
   warning → `conditional`; any unverified area → `unknown`; otherwise
   `ready` (for human approval). Blockers override the score.
5. **Next steps.** The open M4 actions that clear blockers, then warnings,
   in plan order (max 5). No new advice is invented.
6. **Reassessment.** The handler stores `{ current, previous }` compact
   assessments (condition IDs, titles, gates, verdict, score) per user and
   issue and lists cleared, new and changed conditions and the score change.
   Storage problems never fail the analysis.

Category → dimension: blocker, dependent, downstream → dependencies;
service, documentation, open related bug, M1 evidence gap → impact;
recurring failure, historical failure, fix regression, postmortem, similar
history, M2 evidence gap → historical; unverified safeguard (M2 prevention
check), governance, M3 gaps → validation.

## Output (module-result contract)

* `summary`: headline, verdict, verdictLabel, readinessScore, scoreMeaning,
  gate counts (blockers, warnings, unverified, advisories, passed),
  `risks` (total = M4 risksIdentified, open, blocking, …),
  `mustDoBeforeRelease` (= M4 `summary.mustDoBeforeRelease`), dimensions,
  nextSteps, governanceAssessed, decisionId.
* `findings`: `M5:verdict` plus one per open condition (gate, dimension,
  source, riskId, actionIds).
* `graphOverlay`: entities with an open condition, labelled by their most
  serious gate ("Blocks release", "Open before release", "Not verified",
  "Advisory"); the root carries the verdict; M1/M2 edges between them.
* `evidence`: how the score was calculated, and the reason and clearing
  criteria for every condition (citing M4 rationale evidence).
* `data`: verdict, readinessScore, dimensions, conditions, nextSteps,
  targetReleases, decisionRecord (`awaiting-human-decision`,
  `requiresHumanApproval: true`), reassessment, inputs.
* `limitations`: governance unavailable, partial inputs, missing graph
  entities, no verification engine yet, score is not a probability.

## M3 contract (optional input)

M5 reads M3 only through the contract, with the same fields M4 reads:

* `findings[]` and optional `data.obligations[]`, each with `id`,
  `severity`, `title`, `description`, `recommendation`,
  `owner { accountId, displayName }`, `completionCriteria`, `status`,
  `evidenceRefs`, optional `graphNodeIds`.
* `status` values that mean **satisfied** (`satisfied`, `complete`,
  `completed`, `done`, `passed`, `met`, `approved`, `not-required`,
  `not_applicable`, `not-applicable`) become passed checks in the
  validation area. These are the values M4 skips.
* `status` values that mean **not checked** (`unknown`, `unverified`,
  `inaccessible`, `unavailable`, `not-checked`, `not_checked`) make the
  matching M4 governance risk "not verified" instead of a warning.
* Any other status is open; its gate follows the M4 action priority for it
  (so a mandatory obligation M4 marks "Must do before release" blocks).

Once M3 is registered in `DEFAULT_ANALYZERS` nothing else needs to change:
the orchestrator runs it before M4 and M5 and passes it to both.

## Panel and Rovo

* Overview: "Release confidence" card under the assessment heading
  (verdict, score with its meaning, gate counts, completion by area, top
  open conditions, changes since the previous assessment). The heading is
  reconciled with the verdict: a blocked verdict is never under a calm
  heading, and "No known risks found" loses its success tone when M5 is not
  ready.
* Graph: "Release Readiness" view.
* Evidence: "Release Confidence" section (verdict, score calculation, next
  steps, conditions by gate, changes, limitations).
* Rovo: `assess-release-confidence` (function `rovo-release-handler`); the
  serializer sends plain wording only and states that the score is not a
  probability.

## For S1-S3

S1/S2 will mark actions verified; M5 then counts verification instead of
"completed Jira work" and the `NO_VERIFICATION_ENGINE` limitation goes away.
`data.decisionRecord` is the snapshot a release manager's decision should
reference.
