# Code Intelligence Testing

## Commands

From repository root:

```powershell
npm test
git diff --check
forge lint
```

From `static/hello-world`:

```powershell
$env:CI = 'true'
npm test -- --watchAll=false
npm run build
```

All Bitbucket/Code Intelligence tests use deterministic in-memory stubs;
no live Forge provider, network, Jira site, Bitbucket workspace or Rovo
agent is required.

## Automated test coverage

| Suite | Covers |
| --- | --- |
| `tests/bitbucket-auth.test.mjs` | Trusted identity, provider status/profile, token-free storage/return, consent exception propagation, reconnect without redundant consent, local disconnect marker, read-only transport, repository authorization fail-closed |
| Frontend `bitbucket.service.test.js` / `useBitbucketConnection.test.js` | Expected Forge `NEEDS_AUTHENTICATION_ERR` interruption is treated as pending (not an error), real OAuth failures still safe-error, authoritative status reload |
| `tests/bitbucket-client.test.mjs` | GET-only behavior, write rejection, identifier/path/branch/hash validation, URL/redirect/pagination allow-list, HTTP status mapping, bounded retries, timeout, response size/content-type/JSON validation, budget exhaustion; `/2.0/user`, workspace repositories, pull requests, branches, commits, diff/diffstat and source endpoints |
| `tests/bitbucket-discovery.test.mjs` | Exact issue-key matching, PR/branch/commit discovery, accessible workspace search, pagination/search error reporting, per-user+cloud association isolation |
| `tests/bitbucket-rovo-fallback.test.mjs` | Rovo panel-snapshot fallback when Forge provider credentials are invisible in Rovo invocation; explicit disconnect still fails closed |
| `tests/context-request.test.mjs` | Panel cached latest-context reuse, stale/invalid snapshot rejection, code revalidation fail-closed |
| `tests/bitbucket-resolution.test.mjs` | Strict Bitbucket PR URL parsing, non-Bitbucket ignore, dedupe, manual association validation, PR/fork/diffstat collection, sensitive file skip, branch/commit resolution |
| `tests/code-diff-parser.test.mjs` | Multiple files/hunks, line counters, renames/copies/binary, quoted paths, CRLF, header-like hunk content, malformed/truncated warnings, byte/file limits |
| `tests/code-source-collector.test.mjs` | Changed/test/imported file collection, exclusions, file/byte/depth budgets, terminal failures, bounded ranked existing repository inspection |
| `tests/code-symbol-extraction.test.mjs` | JS/TS/JSX AST functions/classes/methods/constants/imports/exports, no execution, stable IDs, parse failure isolation, changed-line mapping |
| `tests/code-dependency-analysis.test.mjs` | Local/external/dynamic/unresolved imports, extension/index resolution, cycles, reverse index, coverage, traversal safety |
| `tests/code-risk.test.mjs` | All 11 rules, severity/confidence/evidence/limitations, secret redaction, test-coverage caution, determinism/bounds |
| `tests/code-context-contract.test.mjs` | Optional schema validation, stable IDs, normalization/redaction, raw field removal, snapshot sanitizer behavior/non-mutation |
| `tests/code-context-integration.test.mjs` | End-to-end collection with fake Bitbucket, raw-source/secret exclusions, auth/403/404/429 states, manual associations, multi-repo grouping, historical comparisons + bounded enrichment, M0 validation/graph |
| `tests/code-module-integration.test.mjs` | M1–M5 additive code behavior and no double counting, M2 code similarity, M3 deduplicated code obligations + code-only changes, S1–S3 evidence/entity reference preservation, module-result contracts |
| `tests/code-graph-integration.test.mjs` | Stable code overlay IDs, PR node merge, file/symbol/import graph edges, no duplicate/dangling IDs, graph validation, legacy graph unchanged |
| `tests/code-security.test.mjs` | Path traversal/absolute/encoded rejection, import escape prevention, secret redaction patterns, resolver trusted identity/fail-closed snapshot stripping, runtime hook revalidation, manifest least-privilege/read-only checks |
| `tests/rovo-code-intelligence.test.mjs` | Bounded/redacted Rovo serializer (no raw source/diff), M0 evidence embedding, code action reuse/fresh discovery/disconnected rejection/size limit, context action identity/association forwarding + strip, snapshot reuse revalidation hook |
| Frontend `bitbucket.service.test.js`, `useBitbucketConnection.test.js`, `CodeIntelligenceEvidence.test.js`, `graphFilters.test.js`, existing suites | Bridge wrappers/errors, connection/association hook state, escaped redacted evidence rendering, graph code filter, accessibility and existing UI regressions |

## Observed local results (this branch, before any live deployment)

Recorded during implementation after final code changes; see final report for
the exact latest command output:

- Root `npm test`: **789 tests, 789 pass, 0 fail** (~3.1 s wall time in this
  environment), including all new code intelligence suites and preserving
  the prior 719-test baseline.
- Frontend `CI=true npm test -- --watchAll=false`: **13 suites, 53 tests
  passed** (~5.7 s).
- Frontend production build: `npm run build` succeeded ("Compiled
  successfully"; main JS 195.23 kB gzipped, CSS 13.87 kB gzipped).
- `git diff --check`: clean.
- `forge lint`: manifest validates with **0 errors / 0 warnings** and **1
  expected major-version approval** because external authentication/remotes
  were added. `forge lint` exits non-zero while reporting only that approval;
  the approval must be accepted only during an authorized deployment.
- `forge eligibility -e development --non-interactive`: reports deployed app
  version **13.4.0** (pre-change deployment) eligible for Runs on Atlassian.
  This does not yet evaluate the local candidate with external auth/remotes;
  re-check after an authorized deployment because external egress can affect
  eligibility.
- `npm audit`: 16 vulnerabilities in the dependency tree (11 moderate, 4 high,
  1 critical); baseline comparison was not separately captured before adding
  `@babel/parser@7.29.21`. No breaking upgrade was applied automatically.

## Deterministic test strategy

- `tests/fixtures/code-intelligence.fixture.mjs` provides `buildCodeContext`,
  `buildSnapshotWithCode` and `fakeClient` with fixed repository UUID,
  commit, diff, source and directory responses.
- Client tests inject a fake transport and non-blocking `sleep` to verify
  retries/timeouts/budgets without wall-clock flakiness.
- Forge external auth tests inject a fake provider factory and in-memory KVS
  stub; no credentials are necessary.
- Snapshot/access hook tests reset the global hook in `finally` blocks to
  avoid cross-test leakage.

## Not executed / live verification pending

The following are **not** validated live and remain pending an authorized
Bitbucket OAuth consumer, site, test repository/PR, test users and
environment approval:

1. `forge providers configure bitbucket` secret storage and real OAuth
   consent/refresh flow.
2. Real Bitbucket Cloud API calls, fork PRs, redirects, rate limiting and
   access-denial behavior.
3. Real Rovo agent invocation with `analyze-code-intelligence` and M0
   `codeIntelligence` output.
4. Revocation from Atlassian connected apps and revalidation after external
   revocation.
5. Panel connection/repository association UI against a real Jira issue.
6. Manual accessibility/browser checks for the new Code Intelligence card
   and evidence section.
7. Deployment with the major-version approval for external authentication.

No live result should be claimed until these are run and recorded using
`docs/LIVE_VALIDATION_CHECKLIST.md`.
