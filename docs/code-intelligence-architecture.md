# Code Intelligence Architecture

Bitbucket Code Intelligence is an optional subsystem of **M0 Context
Discovery** (`src/modules/code-intelligence/`). It does not add a sixth
analytical module: M1–M5 and S1–S3 remain the existing modules and consume
code evidence additively. Older snapshots without `context.codeContext`
continue to validate and analyse exactly as before.

## End-to-end pipeline

```text
Jira issue / development context / user associations
        |
        v
RepositoryResolutionService  (strict Bitbucket PR URLs + manual associations)
        |
        v
BitbucketAuthService + BitbucketClient  (read-only Forge external-auth GETs)
        |
        +--> PullRequestService (PR, commits, diff, diffstat, changed files)
        |        |
        |        v
        |    parseUnifiedDiff (bounded hunks/additions/deletions)
        |
        +--> SourceCollectorService (changed files, related tests, bounded imports)
        |        |
        |        v
        |    SymbolExtractionService (@babel/parser AST, never executed)
        |        |
        |        v
        |    DependencyAnalysisService (resolved/unresolved/external/dynamic, cycles)
        |
        v
CodeRiskService (11 deterministic rules with confidence/evidence/limitations)
        |
        v
HistoricalDiffService (bounded historical PR implementation comparison)
        |
        v
EvidenceBuilderService + CodeContext contract normalization/redaction
        |
        v
M0 snapshot.context.codeContext + snapshot.sources.bitbucket + graph entities
```

## Module map

| Path | Responsibility |
| --- | --- |
| `config/code-intelligence.config.js` | Budgets, exclusions, risk rule metadata/weights, historical weights |
| `contracts/code-context.contract.js` | Optional code context schema, stable IDs, validation, normalization, redaction |
| `clients/bitbucket.client.js` | Strict read-only GET client: URL/redirect/pagination/size/content-type/budget enforcement |
| `services/bitbucket-auth.service.js` | Forge external-auth wrapper, trusted identity normalization, connection status, local disconnect marker, authorized client |
| `services/repository-resolution.service.js` | Strict `https://bitbucket.org/{workspace}/{repo}/pull-requests/{id}` parsing and manual association validation |
| `services/pull-request.service.js` | PR/repository/fork/commit/diff/diffstat collection, changed-file normalization, immutable ref resolution |
| `services/diff-parser.service.js` | Bounded unified diff parser with independent old/new line counters and malformed/truncation warnings |
| `services/source-collector.service.js` | Bounded changed/test/local-import source retrieval and existing-repository inspection |
| `services/symbol-extraction.service.js` | Babel AST symbols/imports/exports extraction and changed-line-to-symbol mapping |
| `services/dependency-analysis.service.js` | Static import classification, local resolution, cycles, reverse index |
| `services/code-risk.service.js` | 11 deterministic code-risk rules with evidence IDs, confidence and limitations |
| `services/historical-diff.service.js` | Weighted file/symbol/pattern/dependency/outcome comparison and bounded historical PR enrichment |
| `services/evidence-builder.service.js` | Minimal redacted evidence records for repos, PRs, files, symbols, dependencies, findings, history |
| `services/graph-overlay.service.js` | Stable repository/PR/file/symbol graph nodes and edges |
| `services/code-context.service.js` | Orchestration of all of the above with safe degradation states |
| `services/code-impact.service.js` | M1 code-impact normalization |
| `repositories/repository-association.repository.js` | KVS storage of issue -> repository coordinates and selected ref; no tokens/source |
| `utils/path-validation.js` | Traversal-safe repository path normalization, exclusions, sensitive-file detection, import candidate helpers |
| `utils/secret-redaction.js` | Credential-pattern redaction/counts; never returns matched values |
| `utils/request-budget.js` | Bounded per-analysis request budget |
| `utils/snapshot-sanitizer.js` | Removes code context and Bitbucket graph entities when access is revoked/disconnected |
| `runtime.js` | Forge runtime wiring for auth service, associations, orchestration and access check |
| `index.js` | Public exports |

M0 integration points:

- `src/modules/context-discovery/services/context.service.js`: Wave 4 runs
  `CodeContextService.collect` after development context and historical
  knowledge; failures are isolated with `settle`. `discover` accepts optional
  `{ identity, userAssociations }`.
- `models/context-snapshot.js`: default `sources.bitbucket` (`not_integrated`)
  and `context.codeContext: null`.
- `services/context-validation.service.js`: validates optional code context;
  older snapshots remain valid.
- `graph/graph-builder.js`: merges code graph overlay entities/edges through
  normal deduplication.

## Data contract (`context.codeContext`)

Provider `bitbucket`, schema `1.0.0`. Summary fields:

- `status`: `collected`, `partial`, `failed`, `authorization_required`, or
  absent/null when not integrated.
- `repositories`, `pullRequests`, `commits`, `changedFiles`, `sourceFiles`
  (metadata only; no raw source content).
- `symbols`, `changedSymbols`, `dependencies`, `historicalChanges`,
  `findings`, `evidence`, `candidateMatches`.
- `coverage`: repositories discovered/authorized, files discovered/analyzed/
  skipped, symbols, resolved dependencies, API requests, source bytes,
  dependency graph completeness and truncation.
- `warnings`, `retrievedAt`.

Changed file hunks contain bounded, redacted diff lines for evidence display.
Full file contents and `rawContent`/`fileContent` are never part of the
contract output.

### Budgets

Configured in `config/code-intelligence.config.js`:

- Repositories 3, pull requests 5, changed files 40, source files 25
- File size 128 KiB, diff 512 KiB, total source 1 MiB, stored diff 32 KiB
- API requests 70, concurrency 3, dependency depth 2
- Historical commits 10 / comparisons 5
- Response 2 MiB, pagination pages 2, redirects 2
- Timeout 4 s, attempts 3

These are application-level bounds; a large repository degrades to a
partial result with explicit warnings rather than exhausting the invocation.

## Downstream integration (additive, no M6)

| Module | Code-aware behavior |
| --- | --- |
| M1 Blast Radius | Adds `data.codeImpact` (changed files/symbols/dependencies/impacted interfaces), Bitbucket evidence records, code-impact finding and footprint counts; limitations from code coverage. |
| M2 Incident Memory | Adds code terms to change profile, historical code comparison reason/boost, `data.codeFootprint`, code evidence, informational code-context finding and merged-PR limitation; legacy behavior unchanged without code context. |
| M3 Governance | New `CODE_RISK_REVIEW` policy rule turns medium+ deterministic findings into deduplicated review obligations (dedup by rule + file with merged evidence), and code-only changes count for `MISSING_VALIDATION_EVIDENCE`. |
| M4 Remediation | Adds `M0`-sourced code-risk entries, target file/symbol steps and safeguard actions, code evidence, `data.codeFootprint` and partial-code limitation. M3's mirror obligations are skipped in the risk register so each code risk is counted once. |
| M5 Release Confidence | Conditions come from M4's risk register (including code risks) without double counting; adds `summary.codeFootprint`/`data.codeFootprint` and partial-code limitation. |
| S1 Mitigation Management | Plan items preserve `evidenceRefs` and `entityIds`; tracker rows expose them. |
| S2 Verification Engine | Verification rows preserve `evidenceRefs`/`entityIds`; code risks participate in existing risk verification status. |
| S3 Knowledge Retention | Retained entries preserve code evidence/entity references; shared outcomes expose only counts/metadata needed for display. |
| M0 snapshot/graph | Code evidence is bounded, validated and merged into the M0 graph; `snapshot.sources.bitbucket` reports source status. |

## Rovo integration

- New read-only action `analyze-code-intelligence` (`rovo-code-handler`)
  returning bounded redacted code metadata (no raw source/diff lines), with
  status/explanation when Bitbucket is not connected or not associated.
- M0 evidence serializer embeds a compact `codeIntelligence` section and lists
  Bitbucket in source coverage when collected.
- Prompt updated with Code Intelligence usage, heuristic/security caveats and
  prohibition on asking for passwords/tokens.
- `resolveAnalysisSnapshot` and Rovo snapshot reuse revalidate code access
  before returning stored evidence.

## Frontend integration

- `static/hello-world/src/services/bitbucket.service.js`: resolver wrappers.
- `hooks/useBitbucketConnection.js`: connection + repository association state.
- `components/code/CodeIntelligenceConnectionCard.js`: connect/disconnect and
  manual association form in Overview.
- `components/evidence/CodeIntelligenceEvidence.js` + Evidence section:
  repositories, PRs, changed files with escaped redacted diff previews,
  symbols, findings, dependencies, historical comparisons, coverage/warnings.
- Graph: new `SOURCE_FILE`/`CODE_SYMBOL` node labels, code relationship
  categories, "Code" filter and code entity count; existing expansion handles
  repository -> file -> symbol/import branches.
