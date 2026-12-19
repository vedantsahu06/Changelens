# S2 — Verification Engine

Answers: **"Did the mitigation work actually fix what it was meant to?"**

S1 tracks the approved plan until its Jira work is done. A finished task
is not proof that a risk is resolved, so S2 asks a person to check each
outcome against the plan's definition of done and record the result with
proof. **Only verified work counts as mitigating its risk** in M4 and M5:
finished but unverified must-do work keeps the release blocked, and a
failed verification sends the action back to the plan (the architecture's
"if verification fails, reassess the mitigation plan").

## Files

| Path | Purpose |
| --- | --- |
| `src/modules/verification/index.js` | Public interface. |
| `config/verification.config.js` | States, outcomes, non-fix resolutions, proof kinds, policy, limits. |
| `services/verification-model.service.js` | Pure rules: verification state per action, record / revoke attempts. |
| `services/proof.service.js` | Proof validation as the user, and re-checks when shown. |
| `services/confluence-proof.client.js` | Confluence pages as the user (`/wiki/api/v2/pages?id=`). |
| `services/workflow-loader.service.js` | Wraps the S1 loader: adds the verification record, re-checked proof and states; writes the state into S1's tracking for M4. |
| `services/verification.service.js` | Pure analyzer: rows, counts, stage, risk status, findings, graph overlay, evidence. |
| `services/verification-request.service.js` | `manageVerification` operations. |
| `repositories/verification.repository.js` | One record per issue in KVS, revisioned. |
| `runtime.js` | Forge instances; `workflowLoader` (S1 + S2) is the loader every analysis uses. |
| `src/resolvers/verification.resolver.js` | `invoke('manageVerification', { operation, ... })`. |
| `src/rovo/...verification*` | Rovo action `get-verification-status` (read only). |
| Panel | `components/verification/*`, `VerificationEvidence`, `VerificationView`, `hooks/useVerificationActions`, `utils/verificationSelectors`. |

## Verification state of an action

Derived on every load from the S1 plan item, the live Jira work (as the
current user sees it) and the recorded attempts:

| State | When |
| --- | --- |
| `not-ready` | No Jira work yet, or the work is not done (also after a reopen). |
| `ready` | Work done, nothing recorded for this work yet (or it was finished again after a failed verification). |
| `verified` | A person confirmed the outcome against the definition of done, with proof. |
| `failed` | A person checked it and it did not meet the definition of done. |
| `closed-without-fix` | The work was closed as Won't Do, Duplicate, Declined, ... Closing it mitigated nothing. |
| `stale` | It was verified, but the work was reopened and finished again, the definition of done was edited, or an attached proof file was removed. |
| `unavailable` | The work was deleted or the user cannot see it. |

Each state carries plain-language `reasons` and automatic `checks` (work
done, closed as completed work, definition of done unchanged, proof
recorded, verified by someone other than the assignee).

A verification is bound to the Jira issue it was made for and to a
fingerprint of the definition of done and expected evidence (whitespace
and case ignored). Tracking the action with new work starts over; the old
attempts stay in the history.

## Recording verification (`manageVerification`)

* `verify` with `outcome: 'verified'` needs Edit issue permission on the
  change, an explicit confirmation of the definition of done
  (`criteriaConfirmed: true`) and at least one proof (`POLICY.minProofs`).
  `outcome: 'failed'` needs a reason; proof is optional.
* `revoke` withdraws the verification that counts, with a reason. The
  attempt stays in the record with who withdrew it and why.
* `check-proof` validates one proof before it is added and returns its
  title.

Every operation re-reads the plan, the live work and the record on the
server; states the panel shows are never trusted. Mutations send the
record `revision`; a stale one returns `CONFLICT`. Identity comes from the
Forge context; the display name comes from `/rest/api/3/myself`.

Self-verification (the assignee verifies their own work) is allowed by
default and always recorded and flagged (`POLICY.allowSelfVerification`
can forbid it).

## Proof

| Kind | Accepted when | Stored |
| --- | --- | --- |
| `attachment` | the file is attached to the tracked work | attachment ID, issue key, file name |
| `jira` | the issue exists and the user can see it; never the change or the work itself | key, summary, status at verification |
| `confluence` | a page on this site the user can open (link or ID) | page ID, title, version |
| `link` | complete https link without credentials | the link; shown as "not checked by ChangeLens" |

Jira and Confluence links pasted as links are checked as those kinds.
Stored proof is re-checked whenever it is shown (one bulk Jira call, one
Confluence call). Every proof in the displayed audit trail is checked,
including proofs on superseded and withdrawn attempts, with current-attempt
proofs prioritised first. A checkable proof is shown only after access is
confirmed for the current user; proof the current user cannot open — or
whose access check could not be completed/is unavailable — is shown only as
"a proof you cannot open", without its name or reference. External links
remain labelled "not checked by ChangeLens". A removed attached file makes
the verification stale; a page edited since verification is noted.

## How S2 reaches M4, S1 and M5

The combined loader writes each action's state into
`workflow.S1.tracking.actions[id].verification`:

* **M4** (`plan-tracking.service.js`): finished plan work counts as done
  only when `verified`; `failed` / `closed-without-fix` leave the action
  open; any other state for finished work is "in progress". Without S2
  (no verification on the entries) done counts as done, as before.
* **S1** shows the state on each done action ("Done · verified",
  "Verification failed"), adds the stage `verified`, a `S1:reassess`
  finding, and the operation `rework-item` (stop tracking the failed
  issue and create follow-up work in one idempotent step).
* **M5** lists S2 under `optionalDependencies`, reports
  `summary.verification` and `decisionRecord.verificationRevision`, and
  explains blockers in words ("... is done in Jira but not verified yet",
  "Verification of ... did not pass"). `NO_VERIFICATION_ENGINE` is
  replaced by `VERIFICATION_COVERS_PLAN_ONLY` when S2 runs.

## Output (module-result contract)

* `summary`: headline, stage (`nothing-to-verify`, `waiting-for-work`,
  `verifying`, `needs-reassessment`, `verified`), counts (verified, ready,
  stale, failed, closed without fix, not ready, unavailable,
  self-verified, must-do unverified / awaiting), risk status counts, next
  actions.
* `findings`: reassess per action, finished must-do work not verified,
  other work ready to verify, stale verifications, unreadable work,
  self-verified work, all verified.
* `graphOverlay` ("verified and unresolved risks"): entities carrying a
  risk whose actions are tracked or verified, coloured by the worst risk
  status (failed, unresolved, accepted, work not finished, awaiting
  verification, covered by other work, verified). Planned actions nobody
  has tracked yet stay in S1 ("Not tracked"). A risk is verified once one
  of its planned actions is, the same rule M4 and M5 use.
* `evidence`: every attempt (including withdrawn ones) with proof.
* `data`: revision, items, risks, accepted actions, history, policy.
* `limitations`: storage or proof checks unavailable, links not checked,
  and that a verification is a recorded judgement with proof.

## Panel and Rovo

* Overview: "Verification" card under the mitigation plan (needs
  attention / waiting for the work (collapsed) / verified; form with
  outcome, definition-of-done confirmation, files on the work, Jira /
  Confluence / link proof, note or failure reason).
* Graph: "Verification Map". Evidence: "Verification".
* Rovo: `get-verification-status` (GET, `rovo-verify-handler`). Rovo
  explains outcomes and failures; it cannot record or withdraw
  verification.

No new scopes: `read:page:confluence` and `read:jira-user` are already
requested.

## For S3

Verified outcomes: `data.items[]` with `state: 'verified'`, the current
attempt (`current`: who, when, proof, note) and the action's risks.
