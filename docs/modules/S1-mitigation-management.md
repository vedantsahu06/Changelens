# S1 — Mitigation Management

Answers: **"Is the approved mitigation plan being carried out?"**

S1 is the architecture's *Human approval of the mitigation plan →
Mitigation Management* step. An engineer reviews the plan M4 proposed,
edits it and approves it; S1 then turns the approved actions into tracked
Jira work and tracks that work until it is done and ready for
verification (S2). Its tracked work flows back into M4's coverage and
M5's verdict, so the whole panel stays consistent.

S1 never decides anything by itself: approval, every Jira change and every
drop is an explicit, permission-checked action by a person. A created or
finished task never counts as proof that a risk is resolved.

## Files

| Path | Purpose |
| --- | --- |
| `src/modules/mitigation-management/index.js` | Public interface. |
| `config/mitigation.config.js` | Stages, item statuses, Jira work settings, limits. |
| `services/plan-model.service.js` | Pure plan rules: approve, amend, edit, drop/restore, attach/detach work, history. |
| `repositories/plan.repository.js` | One plan per issue in KVS; revisions; per-issue work lock. |
| `services/jira-work.service.js` | Jira REST as the user: permissions, work type, create, link, live status, recovery search, owner search. |
| `services/workflow-loader.service.js` | Loads the plan, the live status of its work and the user's permissions. |
| `services/mitigation.service.js` | Pure analyzer: tracker, risk coverage, drift, findings, graph overlay, verification queue. |
| `services/mitigation-request.service.js` | `manageMitigationPlan` operations. |
| `runtime.js` | Forge instances shared by resolvers and Rovo. |
| `src/modules/remediation/services/plan-tracking.service.js` | How M4 counts the approved plan's Jira work. |
| `src/resolvers/mitigation.resolver.js` | `invoke('manageMitigationPlan', { operation, ... })`. |
| `src/rovo/...mitigation*` | Rovo actions `get-mitigation-plan` and `track-mitigation-work`. |
| Panel | `components/mitigation/*`, `MitigationEvidence`, `MitigationTrackerView`, `hooks/useMitigationActions`, `utils/mitigationSelectors`. |

## Lifecycle

1. **Proposed.** M4 drafts the plan (`data.mitigationPlan`, content-hashed ID).
   S1 is `not_executed` with `PREREQUISITES_REQUIRED`.
2. **Review and approve** (panel only). Per action: keep or drop (a drop
   needs a reason), owner (assignable-user search), due date, definition
   of done. The server recomputes M4 for the reviewed snapshot and refuses
   with `PLAN_CHANGED` if the plan ID differs, so the approved plan is
   exactly what the engineer saw plus their edits. Requires Edit issue
   permission on the change. Nothing is created in Jira.
3. **Track.** "Create Jira work" (all untracked, or one action) or "Link
   existing issue". Owner and due date move to Jira; from then on Jira is
   the source of truth for them.
4. **In progress** → **Done, awaiting verification** when every planned
   action that is still needed is done. S2 verifies outcomes from
   `data.verificationQueue`.

Stages: `approved` (nothing tracked yet), `in-progress`,
`awaiting-verification`. Item statuses: `not-tracked`, `todo`,
`in-progress`, `done`, `unavailable` (deleted or no access: never done),
`dropped`.

## Creating Jira work (idempotent, no duplicates)

* Type: a **subtask** of the change (M1 never treats subtasks as
  dependencies). If the change is itself a subtask or the project has no
  subtask type, a **Task linked with "Relates"**, which M1 does not read as
  a blocker. Required create-screen fields S1 cannot fill are named in the
  error, with the advice to create the issue in Jira and link it.
* Fields: summary `Mitigation: <action>`, ADF description (why, steps, done
  when, evidence, plan and action IDs), assignee, due date and priority
  (P1 High, P2 Medium, P3 Low) only when the create screen has them and
  the user may assign. If Jira rejects an optional value the issue is
  created without it and a note says what to set.
* Idempotency: a per-issue KVS lock (90 s, expires on its own) acquired with
  an atomic create-if-absent write (`FAIL_IF_EXISTS`) so concurrent callers
  cannot both acquire it. An expired lock is reclaimed with an atomic cleanup
  marker; release checks ownership best-effort (Forge KVS has no
  compare-and-delete). A failed or interrupted request releases or expires
  its lock. Also: an idempotency label `changelens-<hash(change, action)>`
  plus the issue property `changelens-mitigation` on every created issue,
  and a recovery search (subtasks of / issues linked to the change) that
  re-attaches work an interrupted run created. Tracked actions are never
  created again; a re-approved plan finds its old issues; an issue someone
  unlinked is never re-attached.
* Per-item failures do not stop other items; created work is always
  recorded (with one retry onto a concurrently edited plan).
* At most 12 issues per request (fits the resolver time limit).

## Concurrency and storage

One record per issue (`mitigation:plan:<sha256>`), shared by the team.
Every mutation sends the `revision` it was made against; a stale revision
returns `CONFLICT` and the panel reloads. Records hold plan wording,
owners, dates, Jira keys and an audit history (max 60 entries, approval
kept), never evidence content.

## How S1 reaches M4 and M5

The release and remediation request handlers call the workflow loader and
pass `workflow.S1` to the orchestrator. Workflow modules now run when
their workflow state is supplied (otherwise `not_executed`, as before),
and every analyzer receives `workflow` read-only.

* **M4** (`plan-tracking.service.js`): done work marks the action done and
  its risk addressed; in-progress work marks it in progress; a created,
  unstarted task changes nothing; a dropped action stays open; invisible
  work is ignored. S1-created issues are removed from the risk register.
* **M5** lists S1 under `optionalDependencies` and reports
  `summary.mitigationPlan` (approved, stage, done/total, must-do open,
  overdue, not tracked, accepted risks, new actions since approval) and
  `decisionRecord.mitigationPlanId`. The verdict and score already include
  the tracked work through M4, so nothing is counted twice.

## Output (module-result contract)

* `summary`: headline, stage, counts (planned, dropped, not tracked, to
  do, in progress, done, unavailable, overdue, unowned, must-do open,
  progress), risk coverage counts, drift counts, next actions.
* `findings`: overdue items, untracked must-do work, unowned work,
  unreadable work, risks accepted without mitigation, new actions since
  approval, approved actions no longer needed, all work done.
* `graphOverlay`: risky entities labelled with mitigation status ("2/3
  done", "Not tracked", "Overdue", "Accepted risk", "Done · verify"); the
  annotation carries a `tone` the graph uses instead of severity.
* `evidence`: the approval record and one action record per item with
  its history.
* `data`: plan, items, riskCoverage, drift, verificationQueue, history.
* `limitations`: storage or Jira status unavailable, plan truncated,
  completion is not verification.

## Panel and Rovo

* Overview: "Mitigation plan" card (review form before approval; tracker
  with progress, attention chips, create/link/open/stop tracking, drop and
  restore, edit owner, due date and done criteria, new actions since
  approval, withdraw approval).
* Graph: "Mitigation Tracker" view. Evidence: "Mitigation Tracking".
* Rovo: `get-mitigation-plan` (GET, `rovo-plan-handler`) and
  `track-mitigation-work` (CREATE, `rovo-track-handler`). Rovo asks the
  user to confirm every non-GET action, and the prompt requires listing
  the actions first. Rovo cannot approve or drop; it can only create work
  for an approved plan through the same idempotent handler.

## Scopes

Adds `write:jira-work` (create issues, links, issue properties) and
`read:jira-user` (owner search). Run `forge install --upgrade` after
deploying.

## For S2

`data.verificationQueue` (verification now carries the S2 state; see S2-verification-engine.md): done actions with `completionCriteria`,
`expectedEvidence`, Jira key and completion time, `verification:
'pending'`. S2 decides verified / failed; a failed verification sends the
action back to S1 (reassess the plan).
