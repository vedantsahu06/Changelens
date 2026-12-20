# Code Intelligence Security

This document describes controls implemented for Bitbucket Code
Intelligence and the limits that remain for live verification.

## Trust boundaries and identity

- Every panel resolver and Rovo action derives identity from trusted Forge
  invocation context (`context.accountId`, `context.cloudId`, principal and
  issue extension/context). Payload account/identity fields are ignored.
- Issue keys, repository identifiers, commit hashes, pull request IDs and
  repository paths are validated before use.
- `BitbucketAuthService` requires both a non-empty trimmed `accountId` and
  `cloudId`; it never silently falls back to a shared workspace token.
- Repository associations are keyed by issue + acting user + cloud tenant;
  a missing owner fails closed instead of reading an unscoped record.
- Issue-key discovery only searches repositories accessible to the acting
  user through the same provider credentials, is bounded by repository,
  pagination, PR and commit-match limits, and records structured errors
  instead of fabricating empty results.

## Provider authentication

- Uses Forge external OAuth 2.0 (`api.asUser().withProvider`), with the
  provider's `hasCredentials` / `fetch` runtime APIs.
- Tokens are not read, returned, logged, coordinated through frontend code
  or stored in KVS/git.
- The app stores only a local `disconnectedAt` suppression marker per
  user/cloud/installation hash. Forge's runtime docs do not expose token
  deletion; the disconnect response explains how to revoke the provider
  grant completely from Atlassian connected apps.
- If a provider method for revoke/disconnect exists, it is invoked; failures
  still record local suppression.
- The provider manifest requests only `repository` and `pullrequest`; no
  write/admin/delete scopes. External egress is restricted to
  `https://api.bitbucket.org` and `https://bitbucket.org` via remotes.

## Read-only enforcement

- `BitbucketClient` only performs GET requests; public API methods are read
  operations.
- `BitbucketAuthService.getAuthorizedTransport` rejects any non-GET method
  with `READ_ONLY_VIOLATION` before calling Forge fetch.
- There is no Bitbucket commit, branch, file, PR merge/approve, deployment
  or installation mutation path in the subsystem.
- M0 entity properties/associations store only repository coordinates, refs
  and user association metadata.

## URL, redirect, pagination and SSRF protection

- Every request path/URL must resolve to `https://api.bitbucket.org:443`
  under `/2.0/`, with no credentials in URL, no fragments/query tricks that
  escape validation and no path traversal (`..`, `.`, encoded `%2e`,
  `%2f`, `%5c`, backslashes).
- Redirect responses (`301/302/303/307/308`) are followed only up to
  `maxRedirects` (2) and only after revalidating the destination with the
  same allow-list. Missing/too many redirects fail safely.
- Pagination `next` URLs are validated with the same URL checker and capped
  by `maxPaginationPages` (2).
- HTTPS, hostname, port, username/password, protocol and `/2.0/` prefix are
  all checked. Unsafe forms raise `UNSAFE_URL` / `UNSAFE_REDIRECT` /
  `UNSAFE_PAGINATION_URL`.

## Repository path safety

`normalizeRepoPath` rejects:

- absolute POSIX paths and `~`
- traversal segments `.`/`..`, empty segments and duplicate separators
- backslashes and control/null characters
- percent-encoded `.`, `/` and `\`
- overlong paths (over 1000 characters)

Sensitive paths (`.env*`, `secrets`/`credentials`/`keys` directories, private
key extensions `pem`/`key`/`p12`/`pfx`) and excluded directories
(`.git`, `node_modules`, `vendor`, `dist`, `build`, `coverage`) are skipped
before source retrieval. Binary/unsupported/deleted files are skipped with
explicit coverage records. Local import specifiers cannot escape the
repository root; unresolved/dynamic imports are explicit statuses, never
invented edges.

## Downloaded source handling

- Source is never executed, evaluated or written to disk.
- JavaScript/TypeScript parsing uses `@babel/parser` with error recovery;
  parse failures are isolated to that file.
- Source is held in memory only for AST/dependency/risk analysis and is
  stripped from stored code context. Full source/raw fields are never stored.
- Changed-file previews are bounded to 32 KiB total stored diff bytes.

## Secret handling and redaction

- Credential patterns (private keys, AWS access keys, GitHub/Slack tokens,
  generic password/secret/token assignments and bearer tokens) are replaced
  with `[REDACTED]` before storage/return; counts/pattern names may be
  retained without values.
- Code risk findings never embed matched secret values.
- `redactCodeContext` recursively redacts all strings and removes raw source
  fields.
- Logger output contains counts and warning codes only, not source, paths,
  repository titles or credentials.
- Error mapping uses fixed safe messages; raw provider bodies/errors are not
  returned to panel/Rovo/UI.

## Budgets, retries and safe degradation

- Per-analysis request budget (default 70); budget exhaustion is marked
  `nonRetryable`, so resilience does not spin.
- Bounded attempts (3), timeout (4 s), total elapsed time, retry-after cap
  (2 s), max response size (2 MiB; diff 512 KiB; file 128 KiB), pagination
  (2 pages), redirects (2) and concurrency (3).
- 401/403/404 are non-retryable; 429/5xx/network/timeout use the shared
  `requestWithResilience` policy with capped backoff/jitter.
- Missing authorization, 403, 404, rate limit, timeout, partial collection
  and provider failures map to distinct safe states/warnings; collection
  never throws into M0 (`settle` isolation).
- Unsupported content types, oversized responses and invalid JSON fail safe.

## Stored evidence revalidation / revocation

Persisted snapshots are immutable. To avoid exposing code evidence after
disconnect or revocation:

- Rovo snapshot reuse calls `guardSnapshotCodeAccess` via a registered hook
  (`checkBitbucketCodeAccess`), stripping code context and Bitbucket graph
  nodes/edges on denial or error.
- Panel request handlers for M2/M3/M4/M5 guard loaded snapshots before
  analysis; `getCodeIntelligence` and Rovo Code Intelligence action
  revalidate connection status before returning code context.
- `stripCodeIntelligenceFromSnapshot` removes `context.codeContext`, marks
  `sources.bitbucket` unavailable with reason, removes graph nodes/edges
  sourced from Bitbucket and appends a safe revalidation warning without
  mutating the input snapshot.
- **Limitation:** local suppression cannot force token deletion inside
  Forge; if a provider grant is revoked externally, the next provider check
  fails closed and revalidation hides evidence. Live revocation behavior
  remains pending for an authorized deployment.

## Rovo and frontend exposure

- Rovo Code Intelligence serializer emits only repository/file/symbol
  metadata and deterministic findings, not raw source or diff lines; all
  strings pass secret redaction and record limits.
- Panel Code Intelligence evidence renders React-escaped text; raw HTML in
  diff content is displayed as text, never dangerous HTML.
- Frontend bridge never sends or receives tokens; resolver errors are
  replaced with generic safe messages except explicitly safe validation
  messages.

## Residual limitations

- Heuristic secret detection cannot find every proprietary/credential value.
- Code risk rules are syntax/path heuristics, not proof of defects or
  security vulnerabilities.
- External links and provider-side egress behavior require live verification
  in an authorized environment.
- No live OAuth/Bitbucket revocation test was executed.
