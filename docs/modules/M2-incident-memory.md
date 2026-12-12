# M2 — Incident Memory

**Question answered:** *Have we seen this failure before?*

M2 surfaces relevant historical failures for the engineering change under
review: previous incidents, prior failures in connected work, similar
historical issues, recurring root-cause patterns and relevant postmortems.
It turns M0's unranked historical candidates into ranked, evidence-backed
findings.

## Sources of the specification

| Source | M2 requirement |
| --- | --- |
| `src/shared/contracts/module-registry.js` | M2 depends on M0 only. M3, M4 and M5 depend on M2. |
| `src/shared/contracts/module-result.js` | Output contract: status, summary, findings, graphOverlay, evidence, limitations, data, metadata. |
| Final Architecture, section 2 | Overview: historical risk and recurrence alerts. Graph: connections to historical incidents. Assistant: compare past failures, fixes and mitigations. Evidence: historical incident analysis. |
| Final Architecture, section 4 | Consume the validated M0 snapshot. Do not repeat discovery. Overlays must use stable M0 identifiers. Missing evidence is not evidence of safety. |
| Architecture diagram (Module 2) | Similar historical issues, previous incidents, root-cause patterns, relevant postmortems. |
| Ideation draft ("Incident memory engine") | Input: services, incidents and PIRs. Match shared services, components and keywords, then rank evidence. Output: lessons and proposed prevention checks. A contextual match shows relevance, not causality. |
| PLAT-30 notes | Hybrid similarity (semantic, graph, root cause, technology, metadata, solution effectiveness). Resolution Knowledge Graph relationships. |

## Data flow

```
M0 discoverContext ──► snapshot persisted (SnapshotRepository, per user + issue)
                                   │
frontend invoke('analyzeIncidentMemory', { snapshotId })      Rovo action analyze-incident-memory
                                   │                                         │
incident-memory.resolver ──► request service (identity from Forge context only) ◄┘
                                   │  loads the user's own snapshot (scope, expiry, checksum checked)
                                   ▼
pass 1: analyzeIncidentMemory({ snapshot, snapshotId })        (pure, no network I/O)
                                   │  relevant record keys
                                   ▼
PostmortemSearchAdapter (asUser, bounded CQL on record keys) ──► extra PIR pages
                                   ▼
pass 2: analyzeIncidentMemory({ ..., supplementalDocuments })
  1. validate input              input-validation.service
  2. source coverage             input-validation.service
  3. change profile + records    record-extraction.service
  4. hybrid similarity ranking   similarity.service
  5. root-cause patterns         root-cause-pattern.service
  6. postmortems + lessons       postmortem.service
  7. prevention checks           prevention.service
  8. recurrence after fix,       resolution-knowledge.service
     knowledge graph
  9. historical fix strategy     resolution-strategy.service
 10. evidence, findings, overlay finding-builder / graph-overlay
                                   ▼
            createModuleResult({ module: 'M2', ... })
                                   ▼
ResolutionKnowledgeRepository.save (per user + issue, Forge KVS, best effort)
```

## Module layout

```
src/modules/incident-memory/
  index.js                                     public interface
  config/incident-memory.config.js             weights, tiers, limits, vocabularies,
                                               synonyms, prevention catalogue
  adapters/postmortem-search.adapter.js        targeted Confluence search (asUser)
  repositories/resolution-knowledge.repository.js  knowledge persistence
  services/incident-memory.service.js          pipeline + module result
  services/incident-memory-request.service.js  resolver logic (dependency injected)
  services/input-validation.service.js
  services/record-extraction.service.js
  services/similarity.service.js
  services/root-cause-pattern.service.js
  services/postmortem.service.js
  services/prevention.service.js
  services/resolution-knowledge.service.js
  services/resolution-strategy.service.js
  services/finding-builder.service.js
  services/graph-overlay.service.js
  services/text-analysis.service.js
src/resolvers/incident-memory.resolver.js      Forge wiring, registers 'analyzeIncidentMemory'
src/rovo/actions/incident-memory.action.js     Rovo action wiring (separate commit)
src/rovo/services/incident-memory-*.js         Rovo action + serializer
src/orchestrator/analysis.orchestrator.js      shared orchestrator, registers M1 and M2
```

## Inputs

M2 reads these parts of the M0 snapshot. Its only product API call is the targeted postmortem search described below.

* `context.jira`: the change (summary, description, labels, components, links)
* `context.jiraServiceManagement`: incidents, how they were discovered, affected services
* `context.dependencyTraversal`: bugs, incidents and problems in the connected work
* `context.historicalKnowledge.candidates`: issues found by search, with no Jira link
* `context.confluence.documents`: postmortem and PIR detection, lessons
* `context.developmentContext.pullRequests`: implementation evidence for past fixes
* `graph`: node and edge identifiers for the overlay
* `validation.status`: a snapshot that fails M0 integrity checks is not analysed

## Historical records and relationships

Each record keeps how it is connected to the change, so an inferred
similarity is never presented as a Jira relationship:

| Relationship | Meaning |
| --- | --- |
| `EXPLICIT_LINK` | Directly linked in Jira (or an incident linked to connected work) |
| `TRAVERSED` | Reached through multi-hop dependency traversal |
| `INFERRED` | Found by search or similarity only. Not linked |

Record types are `INCIDENT`, `PRIOR_FAILURE` (a bug, incident, problem or
defect in the traversal) and `HISTORICAL_ISSUE`. If the same Jira key comes
from more than one source, the records are merged and the strongest
relationship is kept.

## Hybrid similarity

| Dimension | Weight | How it is computed |
| --- | --- | --- |
| semantic | 0.25 | TF-IDF cosine over canonical words **and adjacent word pairs**, with synonym groups ("double charge" ≈ "duplicate payment", "resent" ≈ "retry"). The best of whole-text and summary-only is used. **Still lexical, because no embedding service is available.** |
| graph | 0.25 | 1.0 if explicitly linked, 0.75 if traversed. Otherwise 0.6 for a shared service or a link to connected work, and 0.4 for a shared component. |
| rootCause | 0.25 | Dice overlap of failure mechanisms detected in the text (timeouts, retries, duplicate processing, locking…) |
| technology | 0.10 | Dice overlap of detected technologies. If either side mentions no technology, the dimension is **unknown** (left out), not a mismatch. |
| metadata | 0.15 | Mean of label and component overlap |

* If a dimension can't be evaluated, it is left out and the remaining
  weights are re-normalised.
* Tiers: **strong** ≥ 0.5, **moderate** ≥ 0.3, otherwise **weak**. Inferred
  records in the weak tier are dropped. Explicitly connected records are
  always kept.
* **Solution effectiveness** comes from the status and resolution
  (`effective`, `ineffective`, `duplicate`, `unresolved`, `unknown`). It
  breaks ties in the ranking. Linked pull requests are reported as
  implementation evidence.
* Each record also carries extra context: a written fix statement ("Fix:
  …"), quoted lessons, a high-impact flag (Highest/Critical priority or
  Sev-1), SLA breach, and age in days ("recent" means within 180 days).
* A match whose only similarity is wording is flagged with a caution.
* **Calibration:** `analyzeIncidentMemory({ weights })` accepts a weight
  set. Invalid weights fall back to the defaults, and the weights used
  are returned in `data.scoring`.

> The weights and thresholds are **provisional defaults**. The
> specifications name the dimensions but give no numbers, and there is
> no labelled history to tune against. Scores rank records. They are not
> probabilities.

## Findings and severity

| Category | Finding ID | Severity |
| --- | --- | --- |
| Recurrence alert (a pattern that is also in the change) | `M2:recurrence:<mechanism>` | high if any record is unresolved, its fix was ineffective, or a written root cause names the mechanism; otherwise medium |
| Recurrence after fix | `M2:recurred-after-fix:<later>:<earlier>` | high if it shares a mechanism with the change, otherwise medium |
| Previous incident | `M2:previous-incident:<key>` | unresolved + connected → high. Unresolved + inferred → medium. Resolved + explicit → medium. Otherwise low. An ineffective fix raises it one level, and so does a high-impact or SLA-breaching record (never above high) |
| Prior failure | `M2:prior-failure:<key>` | same rules as previous incident |
| Relevant postmortem | `M2:postmortem:<pageId>` | medium if it mentions a relevant record or the change. Low if it only shares a mechanism. The description includes the first lesson |
| Similar historical issue (strong, at most 5) | `M2:similar-issue:<key>` | informational (low if the fix was ineffective) |
| Incident source unavailable | `M2:coverage:operational-incidents` | unknown |

Recurrence and incident findings point to their prevention checks
(`preventionCheckIds`), and the recommendation names the concrete check.
Every finding has `evidenceRefs` pointing to entries in `evidence`.

## Prevention checks (`data.preventionChecks`, `data.documentedPreventionActions`)

* **Catalogue checks.** A failure mechanism in the change that also
  appears in a connected record, a strong match, or a recurring pattern
  gets the matching check from `PREVENTION_CATALOGUE`: what to verify and
  what passing evidence looks like. For example, duplicate processing maps
  to an *Idempotency regression test*: "replay the same request several
  times, including after a timeout, and assert that exactly one side
  effect is produced".
* **Priority** is high for a recurring pattern with unresolved or
  ineffective fixes or a written root cause. Checks are ordered by how
  many written root causes (in records and postmortems) name the mechanism.
* **Coverage.** Connected work items that already test or safeguard the
  mechanism (for example "Add payment retry regression tests") mark the
  check as `planned` or `implemented`. Otherwise it is `no-evidence-found`,
  which means M0 collected no such work, not that the check is missing.
* **Documented actions.** Lessons and action items are quoted verbatim
  from relevant postmortems and records, with lessons that apply to the
  change listed first.

## Historical fix strategy (`data.resolutionStrategy`)

M2 classifies which historical fixes could inform the change, as
structured input for M4 (Remediation Intelligence). It never writes a
new solution.

* **reuse** (Mode A): one strong, effective fix with recorded details
  (a fix statement or PR) that covers every mechanism the change shares
  with history.
* **adapt** (Mode B): a greedy combination of effective fixes that
  together cover as many shared mechanisms as possible.
  `uncoveredMechanisms` lists the rest.
* **generate**: no applicable fix. M4 must propose a new solution.
* A fix is excluded, with a stated reason, if it was not effective, the
  problem recurred after it, it was superseded, it has no recorded
  details, its technology is incompatible, or it shares no mechanism.
  `cautions` lists recurrences that touch the referenced fixes.

## Root-cause patterns

A mechanism found in two or more relevant records is a pattern. When it
also appears in the change, it becomes a recurrence alert. Mechanisms
come from the wording, so patterns are labelled `inferred-from-text`.
Written root-cause statements (for example "Root cause: …") are attached
verbatim.

## Postmortems

A Confluence document counts as a postmortem when its title or content
matches postmortem/PIR markers. It is relevant when it mentions a relevant
record key, mentions the change, or (if titled as a postmortem) shares a
failure mechanism with the change. Lessons, action items and root-cause
lines are extracted verbatim (at most 3 lessons per document, 280
characters each).

**Targeted search.** M0 searches Confluence by the change's key and
labels, so a PIR that only mentions an incident key would be missed.
After a first pass, `PostmortemSearchAdapter` searches Confluence **as the
user** for pages that mention relevant incident, explicitly linked or
strong-match keys. The search uses at most 8 keys, 10 results and 5 page
reads, and only well-formed issue keys go into the CQL. Pages found this
way aren't in the M0 graph, so they appear in findings and evidence but
are not highlighted on the graph. If the search fails, that is reported
as a limitation.

## Resolution Knowledge Graph (`data.resolutionKnowledge`)

All ten PLAT-30 relationship types are produced, each with a `basis`:

| Type | When | Basis |
| --- | --- | --- |
| `SIMILAR_TO` | change → inferred record | `inferred` |
| `CAUSED_BY` | record → mechanism, only when a written root-cause statement names it | `root-cause-statement` |
| `RESOLVED_BY` | record → its resolution, when effective | `resolution-statement` / `recorded-resolution` |
| `IMPLEMENTED_IN` | resolution → linked PR | `linked-pull-request` |
| `VERIFIED_BY` | resolution → merged PR, or done verification work linked to the record | `merged-pull-request` / `linked-verification-work` |
| `FAILED_WITH` | record → resolution, when the fix was ineffective or the problem recurred | `recorded-resolution` / `recurrence-after-fix` |
| `RECURRED_AFTER` | later record → earlier resolution | `inferred-chronology` |
| `SUPERSEDES` | later effective resolution → earlier resolution, after a recurrence | `inferred-chronology` |
| `ADAPTED_FROM` | strategy → referenced resolutions | `strategy-candidate` |
| `DOCUMENTED_IN` | record → postmortem that mentions its key | `explicit-text-mention` |

**Recurrence after fix:** record B recurred after A when A was resolved
effectively, B was created after A's resolution date, they share a
failure mechanism, and they share a service or component or are linked.

Logical nodes use their own prefixes (`resolution:`, `mechanism:`,
`strategy:`) and are never merged into the M0 graph.

**Persistence:** `ResolutionKnowledgeRepository` saves the latest
knowledge graph in Forge KVS for each user and issue. It keeps it for
30 days, applies a size limit, and checks a checksum when reading.
Records are scoped per user because they come from content that user was
allowed to read. An organisation-wide knowledge base needs a
permission-aware design (S3).

## Graph overlay

`highlightedNodeIds` and `highlightedEdgeIds` contain only identifiers
that already exist in `snapshot.graph`. They cover the change, matched
records, their affected services, linked pull requests and postmortems,
plus the edges between them (at most 80). If a referenced entity is
missing from the graph, M2 reports a limitation rather than inventing
the node.

## Status and partial execution

* `completed`: incidents, historical knowledge, Confluence, dependency
  traversal and the graph were all collected.
* `partial`: at least one of those was missing, partial or failed. Each
  gap is listed in `limitations`. If nothing was found and sources were
  missing, `summary.historicalRisk` is `unknown`, never "safe".
* `failed`: the snapshot is malformed or failed M0 integrity validation.
* If the snapshot ID is missing or invalid, M2 throws
  `IncidentMemoryInputError`, because the contract requires one. The
  resolver turns this into a safe error.

## Security

* The issue key and account ID come from the Forge invocation context. A
  payload can only pick a `snapshotId`, which is format-checked and loaded
  inside the caller's own scope by `SnapshotRepository` (ownership, issue,
  expiry and checksum are all checked).
* The only product API call M2 makes is the bounded postmortem search,
  which runs `asUser()`. It uses the existing `search:confluence` and
  `read:page:confluence` scopes. No new scopes are needed.
* Storage and analysis errors are returned as fixed messages. Internal
  details are not exposed.

## Frontend integration

* **Overview**: M2 findings appear in *Key findings*, with the concrete
  prevention check named on each. They replace M0's generic "historical
  records" finding once M2 is available.
* **Graph**: the *Incident History* view renders the subgraph from the M2
  overlay.
* **Evidence**: the *Incident Memory Analysis* section shows the summary,
  limitations, prevention checks with coverage, documented lessons,
  recurrences after fixes, the historical fix strategy, patterns,
  postmortems, ranked matches with fix statements and lessons, and the
  knowledge graph.
* `useIncidentMemory` caches results per snapshot ID, so switching tabs
  does not re-run the analysis.

## Rovo integration (separate commit, needs the M0/Rovo owner's agreement)

* `analyze-incident-memory` action → `index.analyzeIncidentMemoryForRovo`.
* The security model is the same as `discover-engineering-context`:
  validate the issue key, authorize the invocation principal, check
  cloud and installation context, and verify identity and integrity.
* The action reuses the caller's persisted snapshot. If there is none, it
  runs M0 and persists the result, so the M2 result has a snapshot
  identity.
* It returns a bounded serialization (128 KB limit) without internal
  graph, knowledge or snapshot identifiers, plus interpretation guidance.
* The agent prompt now lists M2 and how to present its results.

## Module orchestrator

* M2 is registered in the shared orchestrator
  `src/orchestrator/analysis.orchestrator.js` (`runAnalysis`), next to
  M1. The orchestrator runs modules in topological order from
  `MODULE_REGISTRY`, rejects cycles, validates every result and checks
  its module and snapshot identity. Modules whose dependencies have no
  usable result are `not_executed`, modules without an analyzer are
  `not_implemented`, and workflow modules report their prerequisites.
* Callers can request a subset with `modules`. The context resolver
  requests only M1, because the panel loads M2 from the dedicated
  `analyzeIncidentMemory` resolver (which adds the postmortem search).

## Changes outside `src/modules/incident-memory/`

| File | Change | Commit | Needs agreement |
| --- | --- | --- | --- |
| `src/index.js` | registers the M2 resolver | M2 module | additive only |
| `src/resolvers/incident-memory.resolver.js` | new M2 resolver | M2 module | no |
| `static/hello-world/src/…` | Overview, Graph and Evidence integration | M2 UI | frontend owner review |
| `manifest.yml`, `src/index.js`, `src/rovo/…`, `resources/rovo/prompts/changelens-agent.txt` | M2 Rovo action and prompt | `feat(rovo)` | **yes, M0/Rovo owner** |
| `src/orchestrator/analysis.orchestrator.js` | registers M2 next to M1 | integration merge | M1 owner |

M0 and the shared contracts (`module-registry.js`, `module-result.js`)
are unchanged. The Rovo and orchestration commits are separate, so they
can be dropped or reworked without affecting M2.

## Not in M2's scope

* **Writing new solutions** (strategy "generate", and adapting fix text):
  M4. M2 only supplies the classification and references.
* **Org-wide knowledge retention and verified outcomes**: S2 and S3. M2's
  `FAILED_WITH`, `SUPERSEDES` and `RECURRED_AFTER` come from the records
  and their dates, not from verification results.
* **Embedding-based semantic search**: no embedding service is available.
  The matching uses TF-IDF with phrases and synonyms.

## Tests

* `tests/incident-memory.test.mjs`: contract compliance, serialization,
  dependencies, input validation, snapshot identity, partial execution,
  explicit vs inferred links, patterns, postmortems, evidence
  traceability, duplicate and severity checks, overlay identifiers,
  bounded output, immutability, and the similarity units.
* `tests/incident-memory-advanced.test.mjs`: prevention checks and
  coverage, documented lessons, recurrence after fix, all ten knowledge
  relationship types, the reuse/adapt/generate strategy, synonym matching,
  fix statements, high-impact severity, calibration weights, the
  supplemental postmortem search (including query safety), request flow,
  and knowledge persistence (scope and integrity).
* `tests/incident-memory-request.test.mjs`: caller scoping, client
  identity ignored, invalid IDs, missing snapshots, hidden storage
  errors, safe failures.
* `tests/rovo-incident-memory-action.test.mjs`: Rovo action
  authorization, snapshot reuse and fresh discovery, cloud and identity
  checks, no internal identifiers in the output, safe errors.
* `tests/module-orchestrator.test.mjs`: execution order, cycles,
  dependency blocking, not-implemented modules, identity validation,
  error containment.
* Fixture: `tests/fixtures/incident-memory-snapshot.mjs` (fictional data).

Run with `npm test`.
