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
frontend invoke('analyzeIncidentMemory', { snapshotId })
                                   │
incident-memory.resolver ──► request service (identity from Forge context only)
                                   │  loads the user's own snapshot (scope, expiry, checksum checked)
                                   ▼
analyzeIncidentMemory({ snapshot, snapshotId })   (pure, no network I/O)
  1. validate input            input-validation.service
  2. source coverage           input-validation.service
  3. change profile + records  record-extraction.service
  4. hybrid similarity ranking similarity.service
  5. root-cause patterns       root-cause-pattern.service
  6. postmortems + lessons     postmortem.service
  7. evidence + findings       finding-builder.service
  8. graph overlay             graph-overlay.service
                                   ▼
            createModuleResult({ module: 'M2', ... })
```

## Module layout

```
src/modules/incident-memory/
  index.js                                 public interface
  config/incident-memory.config.js         weights, tiers, limits, vocabularies
  services/incident-memory.service.js      pipeline + module result
  services/incident-memory-request.service.js  resolver logic (dependency injected)
  services/input-validation.service.js
  services/record-extraction.service.js
  services/similarity.service.js
  services/root-cause-pattern.service.js
  services/postmortem.service.js
  services/finding-builder.service.js
  services/graph-overlay.service.js
  services/text-analysis.service.js
src/resolvers/incident-memory.resolver.js  wires Forge KVS + registers 'analyzeIncidentMemory'
```

## Inputs

M2 reads these parts of the M0 snapshot. It never calls product APIs.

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
| semantic | 0.25 | Dice overlap of meaningful words. The best of whole-text and summary-only is used. **Lexical, because no embedding service is available.** |
| graph | 0.25 | 1.0 if explicitly linked, 0.75 if traversed. Otherwise 0.6 for a shared service or a link to connected work, and 0.4 for a shared component. |
| rootCause | 0.25 | Dice overlap of failure mechanisms detected in the text (timeouts, retries, duplicate processing, locking…) |
| technology | 0.10 | Dice overlap of detected technologies (database, cache, queue…) |
| metadata | 0.15 | Mean of label and component overlap |

* If a dimension can't be evaluated (nothing to compare on either side),
  it is left out and the remaining weights are re-normalised.
* Tiers: **strong** ≥ 0.5, **moderate** ≥ 0.3, otherwise **weak**. Inferred
  records in the weak tier are dropped. Explicitly connected records are
  always kept.
* **Solution effectiveness** comes from the status and resolution
  (`effective`, `ineffective`, `duplicate`, `unresolved`, `unknown`). It
  breaks ties in the ranking, so documented successful fixes come first.
  Pull requests linked to a record are reported as implementation evidence.
* A match whose only similarity is wording is flagged with a caution.

> The weights and thresholds are **provisional defaults**. The
> specifications name the dimensions but give no numbers. Adjust them in
> `config/incident-memory.config.js`. Scores rank records. They are not
> probabilities.

## Findings and severity

| Category | Finding ID | Severity |
| --- | --- | --- |
| Recurrence alert (a pattern that is also in the change) | `M2:recurrence:<mechanism>` | high if any record is unresolved or its fix was ineffective, otherwise medium |
| Previous incident | `M2:previous-incident:<key>` | unresolved + connected → high. Unresolved + inferred → medium. Resolved + explicit → medium. Otherwise low. An ineffective fix raises it one level |
| Prior failure | `M2:prior-failure:<key>` | same rules as previous incident |
| Relevant postmortem | `M2:postmortem:<pageId>` | medium if it mentions a relevant record or the change. Low if it only shares a mechanism |
| Similar historical issue (strong, at most 5) | `M2:similar-issue:<key>` | informational (low if the fix was ineffective) |
| Incident source unavailable | `M2:coverage:operational-incidents` | unknown |

An inferred incident becomes a finding only when its match is strong.
Every finding has `evidenceRefs` pointing to entries in `evidence`, and
each entry references the source Jira key or Confluence page ID.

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
failure mechanism with the change. Lessons and action items are extracted
verbatim (at most 3 per document, 280 characters each).

## Resolution Knowledge Graph (logical, in `data.resolutionRelationships`)

| Type | When it is emitted | Basis |
| --- | --- | --- |
| `SIMILAR_TO` | change → inferred record | `inferred` |
| `CAUSED_BY` | record → mechanism, only when a written root-cause statement names it | `root-cause-statement` |
| `DOCUMENTED_IN` | record → postmortem that mentions its key | `explicit-text-mention` |
| `IMPLEMENTED_IN` | effectively resolved record → linked pull request | `explicit` |

These relationships are **not persisted** and are **not added to the M0
graph**. `RESOLVED_BY`, `VERIFIED_BY`, `FAILED_WITH`, `SUPERSEDES`,
`ADAPTED_FROM` and `RECURRED_AFTER` need verified outcome data, which comes
later from S2 and S3.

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
* Storage and analysis errors are returned as fixed messages. Internal
  details are not exposed.
* No new scopes or manifest changes.

## Frontend integration

* **Overview**: M2 findings (recurrence alerts, previous incidents,
  postmortems) appear in *Key findings*. They replace M0's generic
  "historical records" finding once M2 is available.
* **Graph**: the *Incident History* view renders the subgraph from the M2
  overlay.
* **Evidence**: a new *Incident Memory Analysis* section shows the summary,
  limitations, patterns, postmortems and ranked matches with their
  similarity breakdown.
* `useIncidentMemory` caches results per snapshot ID, so switching tabs
  does not re-run the analysis.

## Not yet integrated

* **Rovo**: the agent does not call M2 yet. The Assistant should not claim
  M2 support until a dedicated action is added under the existing
  authorization and serializer architecture.
* **Orchestrator**: there is no central orchestrator yet. M2 is exposed
  through its own resolver and can be called by one later through
  `analyzeIncidentMemory`.

## Changes outside `src/modules/incident-memory/`

| File | Change | Why |
| --- | --- | --- |
| `src/index.js` | registers `registerIncidentMemoryResolvers` (additive) | exposes the M2 resolver on the existing `resolver` function |
| `src/resolvers/incident-memory.resolver.js` | new | Forge wiring for M2 |
| `static/hello-world/src/App.js`, `OverviewTab.js`, `GraphTab.js`, `EvidenceTab.js` | pass M2 state and render it | frontend integration described above |
| `static/hello-world/src/styles/evidence.css` | one list style | Evidence section |

M0, the shared contracts, `manifest.yml` and the Rovo code are unchanged.

## Tests

* `tests/incident-memory.test.mjs`: contract compliance, serialization,
  dependencies, input validation, snapshot identity, partial execution,
  explicit vs inferred links, patterns, postmortems, evidence
  traceability, duplicate and severity checks, overlay identifiers,
  bounded output, immutability, and the similarity units.
* `tests/incident-memory-request.test.mjs`: caller scoping, client
  identity ignored, invalid IDs, missing snapshots, hidden storage
  errors, safe failures.
* Fixture: `tests/fixtures/incident-memory-snapshot.mjs` (fictional data).

Run with `npm test`.
