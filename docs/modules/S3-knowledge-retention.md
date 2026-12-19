# S3 — Knowledge Retention

Answers: **"What did we verify and learn that future changes can reuse?"**

S1 tracks the approved plan, S2 verifies that finished work actually met
its definition of done with proof. S3 keeps those **verified outcomes and
post-release lessons** for future changes. Only an outcome that S2
currently marks `verified` can be retained, and a person must sign it off
explicitly. Unverified work, failed verification and drafts never enter the
trusted memory.

The knowledge store is shared by the team on this site, but reads are
permission-aware: a retained outcome from another change is only shown to
someone who can open that change in Jira. Retained outcomes are evidence to
consider, not proof they apply to a new change.

## Files

| Path | Purpose |
| --- | --- |
| `src/modules/knowledge-retention/index.js` | Public interface. |
| `config/knowledge-retention.config.js` | States, stages, policy, retention days, limits. |
| `services/knowledge-model.service.js` | Pure rules: build a retained entry from a verified attempt, retain / withdraw, outcome IDs. |
| `repositories/knowledge-retention.repository.js` | Shared KVS store: one revisioned record per source issue + index; checksum, expiry, size cap. |
| `services/retained-outcomes.service.js` | Loads retained outcomes and checks Jira access as the current user (`fetchWork`). |
| `services/workflow-loader.service.js` | Wraps the S1 + S2 loader: adds the current record, permission-filtered shared outcomes, warnings. |
| `services/knowledge-retention.service.js` | Pure analyzer: outcome rows, counts, stage, findings, graph overlay, evidence. |
| `services/knowledge-request.service.js` | `manageKnowledgeRetention` operations (`retain`, `withdraw`). |
| `runtime.js` | Forge instances: repository, loader, provider, combined workflow loader. |
| `src/resolvers/knowledge.resolver.js` | `invoke('manageKnowledgeRetention', { operation, ... })`. |
| `src/rovo/...knowledge*` | Rovo action `get-retained-knowledge` (read only). |
| `src/modules/incident-memory/services/verified-outcome-memory.service.js` | Ranks S3 outcomes for M2 with provenance. |
| `src/modules/remediation/services/verified-outcome.service.js` | M4 reuse actions and strategy from S3 outcomes. |
| Panel | `components/knowledge/*`, `KnowledgeRetentionEvidence`, `KnowledgeView`, `hooks/useKnowledgeActions`, `utils/knowledgeSelectors`. |

## Retention lifecycle

1. **Verified in S2.** S3 reads `dependencies.S2.data.items` rows whose
   `state` is `verified` and whose `current.outcome` is `verified`.
2. **Sign off and retain** (panel only). For one verified action the person
   adds an optional post-release lesson and confirms sign-off
   (`signOff: true`). The server re-reads the plan, live Jira work and S2
   record, requires browse + edit permission on the change, checks the
   knowledge record `revision` (a stale revision returns `CONFLICT`), and
   stores the entry bound to the exact verification attempt ID.
3. **Retained.** The entry keeps the action, risks, completion criteria,
   verification (who, when, note, proof references — never proof content),
   sign-off, lesson, mechanisms and technologies. Repeating the same
   retain request is idempotent (no duplicate history or revision bump).
4. **Withdraw** (panel only). Requires a reason and current revision. The
   entry becomes `withdrawn` and stays in the audit history; future
   analyses stop using it.

Retention states: `retained`, `withdrawn`. Stages of the current change:
`nothing-to-retain`, `waiting-for-verified-outcomes`, `ready-to-retain`,
`partially-retained`, `retained`, `needs-review`.

A retained entry whose S2 verification later changes (revoked, re-verified
with a new attempt, or action no longer verified) is flagged as
**needs review** / **outdated**; the person can withdraw it or retain the
current verified outcome again. Retained knowledge is never silently
deleted.

## Storage and security

* **Shared store, permission-aware reads.** One KVS record per source
  issue (`knowledge:retention:record:<sha256>`), plus a bounded index.
  Every record has a `revision`, `expiresAt` (365-day retention policy),
  SHA-256 checksum over canonical JSON (sorted object keys; `checksumVersion: 2`)
  of entries and history, and a 230 KB cap. Canonical JSON is required
  because Forge KVS does not guarantee JavaScript object key order survives
  storage. Legacy version-1 records are accepted only after schema/scope
  validation and are rewritten with the canonical checksum on the next
  save; tampered version-2 records are still rejected.
* **Access filtering.** Before shared outcomes are returned for a change,
  the loader calls Jira `fetchWork` as the current user for every source
  issue; issues absent from the response are hidden entirely (fail closed
  if the check fails). Warnings are reported, never raw Jira errors.
* **Proof.** Only proof references/titles already stored by S2 are kept
  in the record. For the current change, proof is shown from S2's live
  permission-checked presentation. For outcomes from other changes, only
  proof count and kinds are exposed; the person can open the source issue
  to inspect its proof if Jira allows it.
* **Identity and permissions.** Issue key and account ID come only from
  the Forge context. Retain/withdraw require `BROWSE_PROJECTS` and
  `EDIT_ISSUES` as the user. Rovo cannot retain or withdraw.
* **No new scopes.** Uses existing `read:jira-work`, `write:jira-work`,
  `read:jira-user` (display name) and `storage:app`.

## How S3 reaches M2 and M4

The combined loader is used by the panel resolvers and Rovo actions.

* **M2** (`incident-memory.service.js`, `verified-outcome-memory.service.js`):
  the request handler asks the retained-outcomes provider (permission-
  filtered as the user) for outcomes, and M2 ranks them against the change
  using the hybrid similarity dimensions. Matches appear in
  `summary.verifiedOutcomes`, `findings` (`M2:verified-outcomes`,
  category `verified-outcome`), `evidence` (`type: 'VERIFIED_OUTCOME'`,
  id `S3:evidence:outcome:...`), `data.verifiedOutcomes` with provenance
  (source change, verification, sign-off, lesson, cautions) and the graph
  overlay (`retained-knowledge` annotation when the source issue is already
  in the graph). Outcomes are kept apart from historical Jira records;
  relevance is a ranking, not proof of applicability.
* **M4** (`verified-outcome.service.js`, `action-generator.service.js`,
  `strategy.service.js`): M2's `verified-outcome` finding becomes a low risk
  in the register; M4 adds concrete `Reuse the verified outcome from <key>`
  actions (basis `verified-outcome`) and a comparable `verified-outcomes`
  strategy when no Jira historical fix covers a mechanism. `data.verifiedOutcomes`
  carries provenance, and the original S3 evidence ref travels through
  M2 evidence into the M4 evidence trail. The action always asks the
  engineer to confirm the context still applies.
* **M5** is unchanged in its verdict rules; retained outcomes reach it only
  through M4 actions/risks like any other proposed mitigation.

## Output (module-result contract)

* `summary`: headline, stage, stageLabel, counts (verified, retained,
  awaitingRetention, withdrawn, needsReview, sharedOutcomes,
  relevantSharedOutcomes), nextActions.
* `findings`: verified outcomes not retained yet, all retained, retained
  outcomes needing review, relevant retained outcomes from earlier changes.
* `graphOverlay`: entities carrying risks of verified outcomes coloured by
  retention state (`knowledge-retention-status`), connections to retained
  knowledge from earlier changes when the source issue is in the graph
  (`retained-knowledge`), and the change root status (`knowledge-plan-status`).
  Only existing snapshot node/edge identifiers are referenced.
* `evidence`: every verified outcome (`knowledge-outcome`) with its live
  verification proof as the user may see it and retention record, and
  retained outcomes from other visible changes (`retained-outcome`) with
  provenance.
* `data`: revision, items, needsReview, outcomes (shared view with
  relevance and no proof names), connections, history, policy.
* `limitations`: storage/access warnings, permission-filtered notice, and
  that retained outcomes are reviewed evidence to consider, not proof they
  apply to this change.

## Panel and Rovo

* **Overview:** "Knowledge retention" card under the verification card:
  stage, retained/verified progress, chips, retained outcomes needing
  review (withdraw), verified outcomes awaiting sign-off (lesson + explicit
  sign-off form), retained outcomes (lesson, sign-off, withdraw), and
  related retained outcomes from earlier changes (source issue link,
  relevance, lesson).
* **Graph:** "Knowledge Retention" view.
* **Evidence:** "Knowledge Retention" section with status, retained
  mitigation and verification records, retained outcomes from earlier
  changes, connections, history and limitations.
* **Rovo:** `get-retained-knowledge` (GET, function `rovo-know-handler`)
  returns plain wording: retained outcomes, sign-off progress, lessons,
  outcomes needing review, and related outcomes from other visible changes.
  Rovo cannot retain or withdraw.

## Tests

* `tests/knowledge-retention.test.mjs`: model, repository integrity and
  revisions, canonical checksum under KVS key reordering, legacy record
  migration, permission-aware loader, analyzer contract, needs-review
  after verification changes, shared outcome relevance and filtering.
* `tests/knowledge-retention-integration.test.mjs`: request handler
  validation and idempotency, KVS key-reorder sign-off and legacy
  migration, release response, M2/M4 ingestion and provenance, M4
  strategy, Rovo serializer/action, manifest/prompt, panel selectors.
* `tests/helpers/s3-fixture.mjs`: approved plan + Jira work + S2
  verification + S3 repository/loader/handler fixture.
