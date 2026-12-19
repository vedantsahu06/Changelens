# ChangeLens Live Validation Checklist

This checklist is the exact procedure for validating post-audit fixes on a
real Jira/Confluence/JSM/Assets/Teamwork Graph/Rovo development installation.

**Current status: NOT EXECUTED — `LIVE VERIFICATION REQUIRED`.**

Reason: the Forge CLI is authenticated and four environments exist
(`production`, `staging`, `development`, `prayag-dev`), and read-only
`forge install list` shows existing installations on
`powerpuff-boys.atlassian.net` and `one-atlas-hucr.atlassian.net` in the
`development` and `prayag-dev` environments. Those existing installations
and environments are explicitly out of bounds for this remediation sprint.
No authorized new development target, test site, test issue, test users or
Assets schema was supplied, and no deployment or installation was
performed. Do not mark any live check below as passed until it is actually
run and recorded.

## 1. Safety rules

- Never deploy to `production` or `staging`.
- Never deploy, upgrade, reinstall, uninstall, merge or alter the existing
  `development` or `prayag-dev` installations on the sites listed above.
- Use only a target explicitly authorized for this validation, or a new
  dedicated development environment/site agreed with the owner.
- Never paste tokens, cookies, credentials, restricted Confluence text or
  private proof contents into validation notes or logs.
- Live checks use test issues/data created for validation. Do not mutate
  production work items or another developer's environment.

## 2. Preconditions to confirm before any deployment

Record these before running commands:

- Authorized target environment name (not `production`, `staging`, existing
  `development` or `prayag-dev`).
- Authorized site URL, product (Jira with optional Confluence), and owner
  approval for that specific environment/site.
- Test issue key(s) in Jira with browse/edit permission for the test user.
- Test mitigation plan/approved work item for S1/S2 checks.
- Optional Confluence test page(s): one visible to the test user, one
  restricted from a second test user, and one page for proof.
- Optional JSM service/incident test data.
- Optional Assets workspace/object schema: schema name or ID, service ID
  attribute name, dependency reference type name, and a service object
  referencing `ari:cloud:graph::service/...`.
- Two test users (assignee/approver and reviewer) plus a restricted-proof
  reader user for access-boundary checks.
- Rovo agent access for the test user.

## 3. Local pre-deploy gates

Run from the repository root on the candidate tree:

```powershell
npm test
cd static/hello-world
$env:CI = 'true'
npm test -- --watchAll=false
npm run build
cd ../..
forge lint
git diff --check
```

Expected local baseline for this branch at the time of writing:
backend tests pass including all Code Intelligence suites; frontend 13
suites / 53 tests pass; production build passes; `forge lint` reports 0
errors / 0 warnings plus one major-version approval notice for external
authentication; `git diff --check` clean. If deployment prompts for a
major-version approval in the target environment (external auth/remotes or
the added `read:cmdb-schema:jira` scope), record and obtain that approval
during deployment.

## 4. Authorized deploy and install/upgrade

Only after section 2 is confirmed:

1. Confirm the target environment exists and is authorized:

   ```powershell
   forge environments list --non-interactive
   ```

2. Deploy to that dedicated environment:

   ```powershell
   forge deploy --non-interactive --e <authorized-development-environment>
   ```

3. This branch adds the read-only scope `read:cmdb-schema:jira` for the
   bounded Assets schema-discovery fallback. If the target installation was
   installed before this scope existed, upgrade it as required by Forge:

   ```powershell
   forge install --non-interactive --upgrade --site <authorized-site> --product jira --environment <authorized-environment>
   ```

   Confirm the target is not one of the existing `development` or
   `prayag-dev` installations. Forge may also require a major-version
   approval prompt for scope changes; record the version/approval result.

4. Confirm the deployed installation and environment:

   ```powershell
   forge install list --json
   ```

## 5. Assets mapping configuration check

Defaults remain `a_software_registry` / `a_service_id` / `a_depends_on`
(preserved from the original integration, not assumed universal). For a
site using different names, set Forge environment variables in the
authorized environment, for example:

```powershell
forge variables set CHANGELENS_ASSETS_SCHEMA_NAMES "Software Registry" -e <authorized-environment>
forge variables set CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES "Service ID" -e <authorized-environment>
forge variables set CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES "Depends on" -e <authorized-environment>
```

Optional: `CHANGELENS_ASSETS_SCHEMA_IDS`, `CHANGELENS_ASSETS_SCHEMA_DISCOVERY`
(`true`/`false`), `CHANGELENS_ASSETS_SCHEMA_DISCOVERY_TERMS` (comma-separated,
default `software,registry`).

Live verification must confirm either:

- The configured schema selector returns objects and dependencies map without
  warnings, or
- The schema list returns the site's actual schema, discovery selects only
  the matching listed schema (no unrelated schema queried), and any
  ambiguity/missing schema appears as an explicit plain-language warning with
  the available schema names and env variable hint.
- Denied schema discovery (403) degrades to a safe diagnostic without raw
  response bodies.

## 6. Jira and Confluence checks

1. Open the Jira issue panel on the test issue:
   - Snapshot discovery completes; refresh shows previous snapshot while
     loading, and errors are plain language.
   - Jira issue, comments, links and historical search return expected data.
   - No raw HTTP body or token appears in UI logs/errors.
2. Confluence:
   - A visible linked page appears.
   - A page the test user cannot open is shown as a hidden/limitation text,
     not with its title, link or content.
   - If Confluence is disconnected or answers 401/403, the panel shows a
     plain limitation, not a raw status dump.
3. Review `forge logs -n 100 -e <authorized-environment>` after requests for
   unexpected unhandled exceptions or retry storms.

## 7. HTTP resilience checks

Automated tests cover timeout, bounded retry, 429 with/without
`Retry-After`, 5xx, network rejection, cancellation, elapsed budget and
non-retryable writes. Live verification should confirm, where a controlled
test proxy/temporary failure is authorized:

- A slow external source cannot hang the panel beyond the total budget.
- A 429 with a small `Retry-After` recovers within the attempt/time budget;
  a large `Retry-After` returns a safe limitation instead of waiting.
- Writes (creating Jira work, issue links, transitions) are attempted once
  and never duplicate work on retryable-looking responses.
- No raw upstream response body is exposed in the panel or Rovo output.

If rate limiting cannot be induced safely on the test site, record this as
not directly observed and rely on the automated adapter tests plus a "not
exercised live" note — do not claim a live 429 test passed.

## 8. JSM and Assets checks

- JSM request detail, status and SLA enrichment work on a test request.
- Incidents/services from JSM appear with source metadata and warnings.
- Assets:
  - With a matching configured schema, service objects map via the service
    ID attribute and `ari:cloud:graph::service/...`; dependencies map via the
    configured reference type and appear in the service-dependency graph.
  - Near-miss attribute/reference names are not matched silently.
  - A mismatched attribute/reference name produces an explicit warning with
    expected and available names and the relevant environment variable.
  - Incomplete pagination (`isLast === false`) warns that results are
    incomplete.
  - Malformed or denied responses degrade safely.

## 9. Teamwork Graph and Rovo checks

For each authorized read-only Rovo action (`discover-engineering-context`,
`analyze-blast-radius`, `analyze-incident-memory`, `analyze-governance`,
`analyze-remediation`, `assess-release-confidence`, `get-mitigation-plan`,
`track-mitigation-work`, `get-verification-status`,
`get-retained-knowledge`):

- Action succeeds only for an authenticated invoking user with access to
  the issue.
- Response is plain-language, bounded, has no internal IDs/raw HTTP errors,
  and hidden proof is described only as "A proof you cannot open".
- `track-mitigation-work` requires explicit confirmation before creating work;
  no other Rovo action writes verification or governance state.
- Rovo cannot be used to bypass Jira/Confluence/Assets permissions.

## 10. S1 lock and work-creation checks

- Concurrent create from two browser windows/users on the same approved plan:
  one request creates work (bounded by `maxCreatePerRequest`/concurrency), the
  other receives the safe `IN_PROGRESS` response; no duplicate Jira issues are
  created.
- Lock is released after success and after a simulated failure.
- Abandoned lock expiry permits exactly one reclaiming request to proceed.
- An old/stale lock token cannot release a new lock.
- Jira idempotency labels prevent duplicate work after an interrupted request.

## 11. S2 proof-boundary and S3 checks

1. Record a verification with attachment, Jira issue and Confluence proof as
   the reviewer; verify state becomes `verified` and appears in M4/M5 as
   appropriate.
2. Revoke or supersede the verification and record a second verification with
   different proof.
3. As a second user who cannot open the first proof (old attempt or current
   attempt), confirm:
   - The action is still described with proof count but proof name/reference
     is hidden as "A proof you cannot open".
   - No hidden proof title, key, page ID or content appears in panel, Rovo
     serializer, M4/M5 summaries, evidence or S3 retained records.
4. If Jira/Confluence proof re-check is unavailable, confirm checkable proof
   fails closed (hidden title/reference with a clear limitation) rather than
   showing stale proof details; external https links remain labelled
   "not checked by ChangeLens".
5. Confirm a deleted attachment is reported as removed since verification and
   makes the verification stale as designed.
6. Retain a verified outcome in S3 as an authorized user; confirm only
   users who can open the source issue can see the retained outcome, and
   proof content is never copied.

## 11b. Bitbucket Code Intelligence live checks (pending)

These require an authorized Bitbucket OAuth consumer, configured provider
secret, test workspace/repository/PR and test Jira issue. They were not
executed during implementation.

1. Replace `clientId` in `manifest.yml`, run `forge providers configure
   bitbucket -e <authorized-environment>`, deploy with the required major
   version approval, and upgrade the installation.
2. Open the Jira issue panel Overview and connect Bitbucket. Confirm the
   OAuth consent flow, callback and connection status; verify no token appears
   in panel, resolver responses, KVS records or logs.
3. Capture M0 discovery for a linked Bitbucket PR: verify repositories, PR,
   changed files, AST symbols, imports/dependencies, deterministic findings,
   coverage/warnings and Code Evidence section render safely (diff HTML shown
   as text). Confirm no raw source file is stored in the snapshot.
4. Test manual repository association (workspace/slug/branch or commit),
   including a user without repository access (403 should be a safe message)
   and a nonexistent repository (404 safe message).
5. Run `analyze-code-intelligence` in Rovo and verify bounded plain-language
   output with no raw diff/source lines, no tokens and correct limitations.
6. Disconnect Bitbucket in the panel: verify new discovery has no code
   evidence and previously stored snapshot code context/graph code entities
   are hidden. Optionally revoke the grant from Atlassian connected apps and
   confirm revalidation fails closed.
7. Check `forge logs` for sanitized structured counts/codes only.

Until this record exists, Bitbucket live verification remains `LIVE
VERIFICATION REQUIRED`.

## 12. Result record template

For each live run, record in the team's validation log (never in this file
with secrets):

- Date/time, environment, site, app version, actor.
- Command and output summary for tests/build/lint/deploy/upgrade.
- Each checklist section result: PASS / FAIL / NOT EXERCISED, with observed
  text/evidence references and sanitized screenshots if useful.
- Any failure, follow-up owner and date.

Until that record exists, all live-only items remain `LIVE VERIFICATION
REQUIRED`.
