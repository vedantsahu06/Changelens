# ChangeLens — Project Knowledge (S3 handover)

> Reconstructed from the repository on branch `s3` (HEAD `d4b1341`, based on
> `origin/feature/s2-verification-merge`). Every statement below is backed by
> repository files unless marked **Inferred** or **Unverified**.

## 1. Product overview

ChangeLens is an Atlassian Forge app for Jira (Custom UI issue panel + Rovo
agent actions) that helps engineers make evidence-backed decisions about a
Jira change.

- **Problem it solves:** a Jira change is connected to dependencies, services,
  incidents, docs, pull requests, governance obligations, risks, mitigations
  and verification proof spread across Jira/Confluence/JSM/Assets/Teamwork
  Graph. ChangeLens collects that context, analyses it and explains risk and
  release readiness without making release decisions itself.
- **Intended users:** engineers, tech leads, release managers and incident
  responders working on a Jira issue.
- **Vision:** four consistent interfaces (Overview, Graph, Assistant, Evidence)
  over a shared M0 snapshot and independent analytical/workflow modules
  (M0–M5, S1–S3); human approval and human verification are explicit.
- **Product boundaries:** the final release decision remains with an
  engineer; missing evidence is never treated as safety; Rovo and the panel
  never claim unverified work is verified.

## 2. Architecture

```
Jira issue panel (static/hello-world, React 18 + @forge/bridge + @xyflow/react)
   │ invoke(resolver) / requestJira / Rovo
   ▼
src/index.js  (resolver registration + Rovo action exports)
   ├── resolvers/*.js
   ├── modules/context-discovery (M0)
   ├── modules/blast-radius (M1)
   ├── modules/incident-memory (M2)
   ├── modules/governance (M3)
   ├── modules/remediation (M4)
   ├── modules/release-confidence (M5)
   ├── modules/mitigation-management (S1)
   ├── modules/verification (S2)
   ├── orchestrator/analysis.orchestrator.js (DAG execution + contract checks)
   └── shared/contracts (module-registry.js, module-result.js)
Rovo: manifest.yml actions → src/rovo/actions/* → src/rovo/services/*
Storage: Forge KVS via @forge/kvs (storage:app)
```

- **Standard result contract** (`src/shared/contracts/module-result.js`):
  `{ module, schemaVersion: '1.0.0', snapshotId, status, summary, findings,
  graphOverlay: { highlightedNodeIds, highlightedEdgeIds, annotations },
  evidence, limitations, data, metadata }`. Statuses: `completed`, `partial`,
  `failed`, `not_implemented`, `not_executed`.
- **Registry** (`src/shared/contracts/module-registry.js`): M0 foundation,
  M1/M2/M3/M4/M5 analytical, S1/S2/S3 workflow with dependencies and
  prerequisites. M4/M5 declare optional dependencies (`M3`; M5 also `S1`,`S2`).
  S3 is registered as workflow, dependency `S2`, prerequisite
  `VERIFIED_OUTCOMES` (implementation was missing before this work).
- **Orchestrator** (`analysis.orchestrator.js`): topological execution via
  `resolveExecutionOrder`, validates results, rejects snapshot mismatches,
  isolates failures, supports `modules`, `precomputed`, `workflow`, and skips
  workflow modules without supplied workflow state (`not_executed` with
  `PREREQUISITES_REQUIRED`). `DEFAULT_ANALYZERS` had M1–M5, S1, S2 only.
- **Authoritative S3 definition found in repository:**
  - `ChangeLens_Final_Architecture.pdf` §2: S3 — Knowledge Retention:
    Overview outcome summary; Graph connections to retained historical
    knowledge; Assistant retrieves previously verified engineering outcomes;
    Evidence retained mitigation and verification records. "Verified outcomes
    from S3 will inform future incident analysis and remediation
    recommendations." Development order: S3 depends on verified outcomes;
    S1–S3 keep separate persistent workflow records without modifying the
    immutable snapshot.
  - `docs/audit/09-remaining-work-roadmap.md` ROAD-017: build S3
    verified-outcome writer feeding M2 historical memory. Record verified
    remediation outcomes and post-release lessons only after S2
    verification / human sign-off; prevent unverified guesses from polluting
    M2 trusted memory. Acceptance: unverified drafts rejected; verified
    outcomes surface in subsequent M2 runs with provenance citation.
    Affected files: `src/modules/knowledge-retention/**`,
    `src/modules/incident-memory/repositories/resolution-knowledge.repository.js`.
  - `docs/audit/03-module-completion-matrix.md`: S3 = permission-aware
    org-wide retention of verified outcomes & lessons feeding future M2/M4
    runs; needs shared knowledge store, verified-only gate, retention
    policies, M2/M4 ingestion.
  - `docs/modules/S2-verification-engine.md` "For S3": verified outcomes are
    `data.items[]` with `state: 'verified'`, `current` (who, when, proof,
    note) and the action's risks.
  - `docs/modules/M2-incident-memory.md`: M2's per-user
    `ResolutionKnowledgeRepository` is deliberately user-scoped; an
    organisation-wide knowledge base needs a permission-aware design (S3).

## 3. Technology stack

- Node.js 24.x Forge runtime (`manifest.yml`), vanilla ESM JavaScript.
- `@forge/api` 8.6.0-next.4, `@forge/kvs` 2.1.4, `@forge/resolver` 2.0.2.
- Tests: Node built-in `node --test tests/*.test.mjs` (root `npm test`).
- Frontend: Create React App (`react-scripts` 5.0.1), React 18.3.1,
  `@forge/bridge` 7.5.0, `@xyflow/react` 12.x; Jest via
  `CI=true npm test -- --watchAll=false`; production build `npm run build`.
- `forge lint` CLI 16.1.0 (warns Node version unsupported, still runs).

## 4. Repository structure

| Path | Contents |
| --- | --- |
| `manifest.yml` | Modules: Jira issue panel (`codegeist-hello-world-panel`), function keys for resolver and Rovo actions, Rovo agent `changelens-agent`, 8 Rovo actions, resources (`static/hello-world/build`, `resources/rovo`), scopes, app id. Note: scopes block currently appears duplicated from an earlier merge (existing condition). |
| `src/index.js` | Registers all resolvers and exports Rovo action handlers. |
| `src/shared/contracts/` | Module registry and result contract/validation. |
| `src/orchestrator/analysis.orchestrator.js` | Module DAG runner. |
| `src/modules/context-discovery/` | M0: adapters (Jira, Confluence, JSM, Assets, Teamwork Graph, historical search), graph builder, context validation, snapshot repository. |
| `src/modules/blast-radius/` | M1: pure analyzer over M0 snapshot. |
| `src/modules/incident-memory/` | M2: record extraction, hybrid TF-IDF similarity, prevention, postmortems, resolution knowledge graph + per-user repository. |
| `src/modules/governance/` | M3: policy engine, obligations, evidence/waiver lifecycle, Jira governance adapter, governance repository/request service. |
| `src/modules/remediation/` | M4: risk register, historical fixes, action generator, prioritisation, strategies, plan; plan-tracking consumes S1/S2. |
| `src/modules/release-confidence/` | M5: conditions/gates, scoring, verdict, reassessment, request handler, per-user assessment repository. |
| `src/modules/mitigation-management/` | S1: approved plan model/repository, Jira work client, workflow loader, request service, runtime. |
| `src/modules/verification/` | S2: verification model, proof service + Confluence client, repository, combined S1+S2 workflow loader, request service, runtime. |
| `src/resolvers/` | Forge resolvers: context, incident-memory, remediation, governance, release-confidence, mitigation, verification. |
| `src/rovo/` | Rovo actions/services/serializers for M0, M1, M2, M4, M5, S1, S2; authorization + snapshot reuse services. |
| `static/hello-world/` | Custom UI: Overview/Graph/Assistant/Evidence tabs, hooks, selectors, styles, Jest tests. |
| `resources/rovo/prompts/changelens-agent.txt` | Rovo agent prompt (currently says M3/S3 not available). |
| `docs/modules/` | Module docs M2, M4, M5, S1, S2. No S3 doc before this work. |
| `docs/audit/` | Audit report only on `main` (`db7aa30`), not on current `s3` branch. |
| `tests/` | Backend unit/integration tests + fixtures/helpers. |
| `ChangeLens_Final_Architecture.pdf` | Product architecture update (ignored by `.gitignore` via `*.pdf` but present in workspace). |

## 5. Frontend architecture

- `App.js` owns shared state: `useContextDiscovery` (M0 snapshot),
  `useIncidentMemory` (M2, cached per snapshot), `useReleaseAnalysis` (single
  request `analyzeReleaseConfidence` returning M4 `remediation`, M5 `result`,
  S1 `mitigation`, S2 `verification`, plus access; reloads after mutations),
  `useRovoAssistant`.
- Tabs: Overview (`OverviewTab` + model/selectors, cards for Release
  Confidence, Mitigation Plan S1, Verification S2), Graph (`GraphTab` with
  Context Graph + module overlay views via `ContextGraph`; available modes
  context, blast-radius, incident-history, mitigation, mitigation-tracker,
  release, verification; `governance` still placeholder), Assistant
  (`AssistantTab` + Rovo bridge), Evidence (`EvidenceTab` accordion of M0
  evidence sections + M2, Mitigation Plan, Mitigation Tracking, Verification,
  Release Confidence; GovernanceView separate view).
- Mutation hooks: `useMitigationActions`, `useVerificationActions`,
  `useGovernance` invoke resolvers and reload analysis; notices/errors shown
  without corrupting state.
- Design: Atlassian design token CSS variables in `styles/*.css`, panel-width
  responsive cards, status tones (`neutral/warning/success/danger`),
  accordion rows, progress bars.

## 6. Backend architecture and conventions

- Pure analyzers accept `{ snapshot, snapshotId, dependencies, workflow,
  metadata }`, never do I/O except M2's request handler postmortem search, and
  return contract results. Request services are factories with injected
  dependencies (repositories, Jira/Confluence clients, `loadWorkflow`, clock,
  logger) for tests.
- Workflow modules S1/S2:
  - Repository pattern in KVS keyed by hashed issue/account; one record per
    issue; optimistic `revision`; history bounded; proof content never
    copied.
  - `workflowLoader` combines S1 + S2: loads plan, live Jira work as current
    user, permissions; verification record + derived states; writes
    verification into `workflow.S1.tracking.actions[id].verification` so M4
    counts only verified finished work; S1/S2/M4/M5 consistent.
  - Request handler identity/issue only from Forge context; payload selects
    data; permission `getPermissions` as user; safe fixed errors; server
    re-reads state on every mutation.
- **Authentication/authorization:** Forge context `accountId` + issue key;
  all Jira/Confluence calls use `api.asUser()` (`requestJira` /
  `requestConfluence`) so Atlassian enforces access; Rovo actions validate
  issue key pattern, invocation principal, issue access as user, cloud
  context vs installation, snapshot ownership/integrity/freshness; bounded
  serializers; M0 snapshot repository checks account/issue/expiry/checksum.
- **Scopes (`manifest.yml`):** `read:jira-work`, `write:jira-work` (S1),
  `read:jira-user` (S1 owner picker), Teamwork Graph read scopes,
  `search:confluence`, `read:page:confluence`, JSM read scopes, Assets
  `read:cmdb-object:jira`, `storage:app`. No new scopes needed for S3.

## 7. Data models and persistence (Forge KVS)

| Repository | Key scope | Record | Notes |
| --- | --- | --- | --- |
| `SnapshotRepository` (M0) | user+issue+snapshot | snapshot, expiry, checksum | ownership/expiry/integrity enforced; gzip bounded? audit notes gaps. |
| `ResolutionKnowledgeRepository` (M2) | per user+issue, 30 days | resolution knowledge graph, checksum, max bytes | user-scoped because content came from user-visible sources. |
| `GovernanceRepository` (M3) | per issue | governance state | merged from branch. |
| `ReleaseAssessmentRepository` (M5) | per user+issue | last two compact assessments | reassessment data. |
| `MitigationPlanRepository` (S1) | per issue | approved plan, revisions, items/work/history | share by team; optimistic revision; work lock. |
| `VerificationRepository` (S2) | per issue | verification attempts, entries, history, revision | references proof only; never proof content. |

## 8. User workflows

1. Open Jira issue panel → M0 discovers and persists snapshot; Overview
   shows assessment, key findings, metrics, release confidence, mitigation
   plan, verification card.
2. Review M4 proposed plan → S1 approve/edit actions (owner, due date,
   definition of done) → create/link Jira work → track live Jira status.
3. When work is done, S2 reviewer records verification (verified with proof +
   criteria confirmation, or failed with reason), can revoke; verification
   feeds M4 (done only when verified) and M5 verdict/blockers.
4. Graph views show overlays per module; Evidence shows full trails;
   Assistant asks Rovo actions (read only except S1 `track-mitigation-work`
   which creates Jira work after user confirmation).
5. **S3 (to implement):** after S2 verification, a person signs off a
   verified outcome (+ optional post-release lesson) into the shared
   permission-aware knowledge store; it then appears as retained knowledge
   in Overview/Graph/Evidence/Rovo and is ingested by future M2/M4 analyses.

## 9. Milestone verification table

| Milestone | Reported status | Repository evidence | Verification status |
| --- | --- | --- | --- |
| M0–M5 | Completed | M0 context-discovery + snapshot repo/tests; M1 blast-radius analyzer/tests; M2 incident-memory services/repo/tests; M3 governance engine/service/adapter/repo/resolver/tests (merged, audit noted M3 Graph/Rovo gaps and M5 stateful governance provider not wired); M4 remediation services/tests; M5 release-confidence services/repo/tests. | **Verified (with caveats)** for backend/tests; M3 Graph & Rovo action missing, M5 `release-confidence-request.service.js` does not accept stored M3 `governanceProvider` (**Partial** for cross-module wiring). |
| S1 | Completed | `src/modules/mitigation-management/**`, resolver `manageMitigationPlan`, panel PlanReview/Tracker, Rovo `get-mitigation-plan`/`track-mitigation-work`, tests `mitigation-management*.test.mjs`, doc `S1-mitigation-management.md`. | **Verified** (593-test suite passes S1 tests). |
| S2 | Completed | `src/modules/verification/**`, resolver `manageVerification`, panel VerificationCard/evidence/graph, Rovo `get-verification-status`, tests `verification-*.test.mjs`, doc. | **Partial** — baseline suite had **1 failing test** (`verification-engine.test.mjs` end-to-end graph tone after M3 merge); fixed in this branch. |
| S3 | Current milestone | Registry stub only (`S3` workflow, dependency S2, prerequisite VERIFIED_OUTCOMES); auditor/architecture docs define scope (ROAD-017); no implementation, no resolver/Rovo/panel/tests. | **Not started** before this work. |

## 10. API / resolver inventory

- Resolvers: `discoverEngineeringContext`/context resolvers (context.resolver),
  `analyzeIncidentMemory`, `analyzeRemediation`, governance resolvers,
  `analyzeReleaseConfidence`, `manageMitigationPlan`, `manageVerification`.
- Rovo actions: `discover-engineering-context`, `analyze-blast-radius`,
  `analyze-incident-memory`, `analyze-remediation`,
  `assess-release-confidence`, `get-mitigation-plan`,
  `track-mitigation-work`, `get-verification-status`.
- S3 adds: resolver `manageKnowledgeRetention` (`retain`, `withdraw`),
  Rovo `get-retained-knowledge` (GET, read-only).

## 11. Testing commands and baseline (before S3 work)

```powershell
npm test                                      # root, Node test runner
cd static/hello-world; CI=true npm test -- --watchAll=false; npm run build; cd ../..
forge lint
git diff --check
```

- Backend baseline: **593 tests, 592 pass, 1 fail** (S2 graph overlay
  annotation after M3 merge; see above).
- Frontend baseline: **4 suites, 21 tests pass**; production build passes.
- `forge lint` before frontend build failed because `static/hello-world/build`
  was empty; after `npm run build` it finds files. Existing manifest has
  duplicated scope entries (from merge) and a major-version-approval notice
  due to scope modification history.

## 12. Known limitations / technical debt

- Audit findings register (on `main`) documents unmerged history earlier,
  M3 Rovo/Graph gaps, M5 stateful governance provider gap, M0 Assets schema
  hardcode, no HTTP timeouts/429 backoff, storage hardening gaps, template
  README, duplicate/unused manifest scopes.
- Current branch has duplicate scope blocks in `manifest.yml`; debug
  `console.log` lines were left in `tests/verification-engine.test.mjs` by
  the merge commit.
- M2's semantic matching is lexical TF-IDF; no embeddings.
- S2 verification is a recorded human judgement with proof references; it
  does not inspect proof contents.

## 13. S3 dependencies and integration points

- **Inputs:** S2 verified outcomes (`dependencies.S2.data.items` verified rows
  with current attempt, proof and risk ids/titles), S1/S2 workflow state via
  combined loader, M4 risks via S2 result, M0 snapshot for graph overlay.
- **Outputs:** S3 module result contract; persisted shared retained outcomes;
  M2 request handler ingestion (`analyzeIncidentMemory` optional
  `retainedOutcomes`) and M4 remediation actions/strategies/data; release
  confidence response `knowledge` + panel props; Rovo action/serializer/prompt;
  docs and tests.
- **Security invariants to preserve:** identity from context only; writes
  require browse+edit; verified-only gate enforced server-side; shared reads
  filtered through Jira `fetchWork` as the current user; no proof content
  copied; optimistic concurrency; bounded records/response; safe errors;
  existing S1/S2/M4/M5 behavior unchanged when S3 state is absent.

## 14. S3 implementation outcome (after this work)

- `src/modules/knowledge-retention/**` implements S3: shared revisioned KVS
  repository (checksum, 365-day expiry, size cap, index), pure model,
  permission-aware retained-outcomes loader, S1+S2+S3 workflow loader,
  analyzer and `manageKnowledgeRetention` request handler (`retain`,
  `withdraw`).
- Orchestrator registers `S3`; release-confidence response carries
  `knowledge` and `mitigationAccess.canRetain`; panel Overview/Graph/Evidence
  consume it; Evidence has a "Knowledge Retention" section and Graph a
  "Knowledge Retention" view.
- M2 ranks S3 retained outcomes with provenance (`data.verifiedOutcomes`,
  findings, evidence, overlay) and M4 turns them into reuse actions/strategy;
  Rovo action `get-retained-knowledge` (`rovo-know-handler`) + prompt updated.
- Baseline S2 failing graph-overlay test was fixed by excluding risks whose
  actions are only untracked from the verification overlay (S1 shows them
  as "Not tracked").
- **Post-deploy S3 storage fix:** Forge KVS does not preserve JavaScript
  object key order, so the original insertion-order JSON checksum made
  saved records fail integrity verification on read (`STORAGE_UNAVAILABLE`).
  The repository now hashes canonical JSON (recursively sorted keys,
  `checksumVersion: 2`), accepts structurally valid legacy records for
  migration, and rewrites them with the canonical checksum on the next
  save; malformed/tampered records are still rejected. Tests simulate
  KVS key reordering and legacy migration, and cover successful retention
  plus storage failure paths.
- Verification after S3: root `npm test` **615 tests, 615 pass** (one
  existing M0 timing test can flake under heavy parallel load; rerun
  passes); frontend Jest **5 suites, 23 tests pass**; frontend production
  build passes; `git diff --check` clean; `forge lint` has **0 errors /
  0 warnings** and one existing major-version **approval** notice from
  the earlier scope changes (no new scopes were added by S3).
- Detailed S3 documentation: `docs/modules/S3-knowledge-retention.md`.

## 15. Post-audit remediation status (repository-derived)

These findings are derived from the current repository, tests and local
Forge CLI metadata. They are kept separate from the original audit report,
which is not recoverable on this branch (see below). Live-only checks remain
`LIVE VERIFICATION REQUIRED` until executed on an authorized target using
`docs/LIVE_VALIDATION_CHECKLIST.md`.

### Original audit recovery status — BLOCKED

- `docs/audit/09-remaining-work-roadmap.md` and
  `docs/audit/03-module-completion-matrix.md` are referenced in this
  document as existing on `main` at commit `db7aa30`.
- That commit/object is not present in the local repository
  (`git cat-file db7aa30` fails with invalid object name); the files are not
  in local refs, stashes or the working tree. They cannot be recovered from
  the repository state available here.
- Owner action: recover the original audit files/commit from the remote or
  original author and attach them, or re-issue the audit register. No audit
  content was fabricated or reconstructed into `docs/audit/`.
- This section's remediation status is repository-derived and does not
  replace the missing original audit.

### Fixes verified locally (`FIXED AND TEST-VERIFIED`)

1. **S1 work-lock atomicity.**
   `src/modules/mitigation-management/repositories/plan.repository.js`
   now acquires the per-issue lock with atomic `FAIL_IF_EXISTS` KVS writes
   (with whole-second TTL), reclaims expired/malformed locks through an
   atomic reclaim marker, re-verifies ownership before release (best effort:
   KVS has no compare-and-delete), and rotates a new token. `createWork`
   continues to release the lock in `finally`; idempotency labels and
   recovery search protect interrupted runs.
   Tests: concurrent acquisition yields exactly one token, loser receives
   `IN_PROGRESS`, stale expiry/reclaim admits one caller, old/mismatched
   tokens cannot release a new lock, failed work creation releases the lock,
   no duplicate Jira work is created.
2. **Shared HTTP timeout/429/5xx resilience.**
   `src/shared/utils/resilient-request.js` and
   `src/shared/utils/forge-request.js` implement bounded per-attempt
   timeout, total elapsed budget, capped attempts/backoff with jitter,
   `429` + `Retry-After` (seconds or HTTP date, only when within the safe
   cap/budget), retryable `5xx`/network/timeout for idempotent reads, and no
   automatic retry for writes or `401/403/404/other 4xx`. All product call
   sites (M0 adapters, governance adapter, Jira work service, S2 proof
   client, Rovo authorization) route through these helpers; read-only POST
   searches (JQL/AQL/bulkfetch) are explicitly marked idempotent. Raw
   upstream bodies are not exposed in Assets/request diagnostics.
   Tests: success, timeout, bounded retry, 429 with/without `Retry-After`,
   large `Retry-After` cap, 401/403/404 no retry, 5xx, network rejection,
   cancellation during backoff, elapsed-budget exhaustion, non-retryable
   writes, read-only POST retry, Confluence and Teamwork Graph helpers.
3. **Assets schema assumptions.**
   `src/modules/context-discovery/config/assets.config.js` centralises the
   mapping: schema names/IDs, service ID attribute names, dependency
   reference type names, discovery toggle/terms. Defaults preserve
   `a_software_registry` / `a_service_id` / `a_depends_on` as legacy
   defaults, not universal conventions. Every list can be overridden by
   constructor options or Forge environment variables
   (`CHANGELENS_ASSETS_SCHEMA_NAMES`, `CHANGELENS_ASSETS_SCHEMA_IDS`,
   `CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES`,
   `CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES`,
   `CHANGELENS_ASSETS_SCHEMA_DISCOVERY`,
   `CHANGELENS_ASSETS_SCHEMA_DISCOVERY_TERMS`).
   `assets.adapter.js` queries configured selectors first; on zero objects it
   uses the bounded `objectschema/list` endpoint (`read:cmdb-schema:jira`
   scope added) and only selects actual listed schemas matching configured
   selectors or names containing all discovery terms, reporting ambiguous,
   missing, denied, empty, malformed and partial responses with safe
   diagnostics and available schema/attribute/reference names. No unrelated
   schema is guessed; exact configured name matching avoids near-miss false
   mapping.
   Tests: config precedence/env/escaping, default/configured/env mapping,
   multi-workspace discovery, schema-key resolution via listed schema,
   schema-ID fallback, missing/ambiguous/denied/empty/malformed/partial
   responses, attribute and reference-type mismatch/near-miss diagnostics,
   no raw upstream body leak.
4. **S2 proof boundary.**
   `workflow-loader.service.js` now re-checks proof from every attempt shown
   in the evidence trail (including superseded/withdrawn attempts), listing
   current-attempt proofs first to keep them within the bounded check cap.
   `verification.service.js` `presentProof` fails closed: checkable proof
   (attachment/Jira/Confluence) is shown with title/reference only when
   access was confirmed (`accessible === true`); hidden, unconfirmed or
   unavailable checks omit name/reference and present a safe limitation.
   External links remain labelled as not checked. Tests cover historical
   revoked-attempt proof hidden after access loss (no title/key/serialized
   leak), current proof visible, and fail-closed presentation for missing or
   unavailable statuses.
5. **Accessibility baseline.**
   `static/hello-world/src/utils/accessibility.test.js` adds dependency-free
   source plus DOM checks (button types, image alt, form-control accessible
   names/wrapping labels, click targets, tab semantics/keyboard movement,
   alertdialog focus/Escape, hidden/external proof wording). Three
   `ContextGraph`/`GraphInspector` buttons missing explicit
   `type="button"` were fixed. Frontend tests: **8 suites, 31 tests pass**.
   Manual browser/screen-reader checklist: `docs/ACCESSIBILITY_CHECKLIST.md`
   — manual items `LIVE VERIFICATION REQUIRED`.
6. **Line-ending policy / CRLF cleanup.**
   Added `.gitattributes` (`* text=auto eol=lf`, CRLF only for Windows
   script extensions) and `.editorconfig` (`end_of_line = lf`). Tracked
   working-copy text files were normalized to LF; `git diff --check` is clean;
   `git ls-files --eol` shows no working-tree CRLF files.
7. **Forge bundler compatibility (`out_namespaceObject` runtime fix).**
   Root `package.json` no longer sets `"type": "module"`; the test script uses
   `--experimental-default-type=module` instead. With package type module the
   Forge Node bundler miscompiled the default `@forge/resolver` import as
   `new out_namespaceObject()`, causing the resolver invocation error
   `out_namespaceObject is not a constructor`. A local Forge bundle was
   reproduced and verified: without package type module, the bundle emits the
   resolver default access correctly and loads with a callable `handler`.
   `tests/release-artifacts.test.mjs` guards against reintroducing package
   type module.
8. **Live validation procedure.**
   `docs/LIVE_VALIDATION_CHECKLIST.md` documents prerequisites, guardrails,
   pre-deploy gates, dedicated-environment deploy/scope upgrade commands,
   Assets variable configuration, Jira/Confluence/JSM/Assets/Teamwork
   Graph/Rovo checks, S1 concurrency, S2 proof boundary and S3 checks, plus a
   result-record template. Existing `development`/`prayag-dev` installations
   were not altered and no deployment/install was performed.

### Live-only / outstanding items

- `LIVE VERIFICATION REQUIRED`: deployment, manifest scope upgrade, live
  Jira/Confluence/JSM/Assets/Teamwork Graph/Rovo behavior, live 429/timeout
  behavior, live S1 multi-user concurrency, live proof access boundaries and
  manual accessibility checks. See `docs/LIVE_VALIDATION_CHECKLIST.md`.
- `BLOCKED`: original audit report recovery at commit `db7aa30` (above).
- `DEFERRED WITH JUSTIFICATION`: Assets mapping uses confirmed REST
  endpoint and environment/constructor configuration; no end-user settings
  UI was added in this remediation because configuration is site-level and
  can be set with Forge environment variables. M2 remains lexical TF-IDF
  (no embedding service). S2 remains a recorded human judgement with proof
  existence/access checks, not content inspection.
- Scope note: `manifest.yml` now includes read-only
  `read:cmdb-schema:jira` solely for the bounded schema-discovery fallback;
  the target installation must be upgraded after deployment before that
  fallback can work live.

## 16. Bitbucket Code Intelligence subsystem (this branch)

Added as an optional read-only subsystem of M0 (`src/modules/code-intelligence/`)
without creating M6 and without resetting prior uncommitted work:

- Forge external OAuth provider `bitbucket` (scopes `repository`,
  `pullrequest`; remotes `bitbucket-rest` and `bitbucket-site`), read-only
  `BitbucketClient`, guarded auth transport and KVS repository association
  storage. Tokens remain in Forge; disconnect stores only a local suppression
  marker. Manifest client ID is a placeholder and provider secret must be
  configured with `forge providers configure bitbucket`.
- Deterministic pipeline: strict PR/repository resolution, bounded diff
  parser, Babel AST symbol/import/export extraction (never executes source),
  local dependency graph/cycles, 11 deterministic code-risk rules, bounded
  historical implementation comparison, redacted evidence builder and graph
  overlay.
- M0 snapshot extension `context.codeContext` + `sources.bitbucket`, optional
  validation compatibility, graph merge, trusted identity propagation from
  Jira panel (`discoverContext`) and Rovo actions, and a runtime hook that
  hides stored code evidence when Bitbucket access is denied/disconnected.
- Additive downstream consumption: M1 `codeImpact`; M2 code footprint/code
  similarity; M3 deduplicated `CODE_RISK_REVIEW` obligations and code-only
  validation trigger; M4 M0-sourced code risks/safeguard actions/evidence
  (M3 mirror skipped to avoid double counting); M5 code conditions/footprint
  via M4 without double counting; S1–S3 preserve evidence/entity references.
- Rovo action `analyze-code-intelligence` (`rovo-code-handler`), bounded
  redacted serializer (no raw source/diff lines), M0 evidence embedding and
  prompt updates. Panel: Overview Bitbucket connection/association card,
  Evidence Code Intelligence section with escaped redacted diff previews,
  graph code labels/categories/filter/count; frontend bridge wrappers/hook.
- Detailed docs: `docs/bitbucket-integration.md`,
  `docs/code-intelligence-architecture.md`,
  `docs/code-intelligence-security.md`, `docs/code-intelligence-testing.md`.
- Live OAuth/Bitbucket/Rovo/deployment verification remains pending; the
  manifest now triggers a major-version approval for external auth. Do not
  deploy without an authorized target and provider credentials.
