# Bitbucket Cloud Integration

ChangeLens integrates with Bitbucket Cloud as an optional, read-only code
intelligence source for Jira issues. It is a subsystem of M0 Context
Discovery and never modifies Bitbucket data.

## Authentication architecture (verified against official documentation)

The integration uses **Forge external authentication (OAuth 2.0)**, not a
shared workspace token or app password.

Official references consulted on 2026-12-19:

- Forge manifest providers:
  <https://developer.atlassian.com/platform/forge/manifest-reference/providers/>
- Forge external fetch API:
  <https://developer.atlassian.com/platform/forge/runtime-reference/external-fetch-api/>
- Forge remotes:
  <https://developer.atlassian.com/platform/forge/manifest-reference/remotes/>
- Forge permissions / external egress:
  <https://developer.atlassian.com/platform/forge/manifest-reference/permissions/>
- Forge external OAuth tutorial:
  <https://developer.atlassian.com/platform/forge/use-an-external-oauth-2.0-api-with-fetch/>

Forge stores and refreshes the user's OAuth tokens. The app calls
`api.asUser().withProvider('bitbucket', 'bitbucket-rest')`; tokens never
reach the browser, resolver return values, logs, snapshots or git. The
runtime API does not expose a token-deletion method, so ChangeLens stores
only a small local suppression marker (`disconnectedAt`) in KVS and tells
the user that full credential revocation is managed from Atlassian connected
apps. Residual stored code evidence is hidden through revalidation hooks
(see `docs/code-intelligence-security.md`).

### Manifest configuration

`manifest.yml` declares:

- Provider key `bitbucket`, display name `Bitbucket Cloud`, type `oauth2`,
  bearer method `authorization-header`.
- Scopes: `repository` and `pullrequest` only (minimum read access needed
  for repository metadata, source files, branches, commits and pull request
  diffs/commits/diffstat). No write, admin or delete scopes are requested.
- Remotes:
  - `bitbucket-rest` -> `https://api.bitbucket.org`
  - `bitbucket-site` -> `https://bitbucket.org`
- OAuth actions:
  - Authorization: `bitbucket-site` path `/site/oauth2/authorize`
  - Exchange / refresh: `bitbucket-site` path `/site/oauth2/access_token`
    with `useBasicAuth: true`
  - Profile: `bitbucket-rest` path `/2.0/user` mapped from `account_id`,
    `display_name` and `links.avatar.href`
- External fetch backend permissions reference only the two remotes (no
  wildcard domains).
- The resolver function and Rovo functions (including
  `rovo-code-evidence`) declare
  `providers.auth: [bitbucket]`.
- `clientId` contains the Bitbucket OAuth consumer key for this app; the
  matching client secret is configured per environment with
  `forge providers configure bitbucket` and is never stored in the manifest.

## One-time setup (not executed in this repository task)

1. In Bitbucket Cloud, create an OAuth consumer for the workspace with
   callback URL `https://id.atlassian.com/outboundAuth/finish`.
2. Put its client ID in `providers.auth[].clientId` in `manifest.yml`.
3. Configure the client secret for the target Forge environment:

   ```powershell
   forge providers configure bitbucket -e <environment>
   ```

4. Lint and deploy to an authorized non-production environment:

   ```powershell
   forge lint
   forge deploy --non-interactive --e <environment>
   ```

   Adding external authentication triggers a major-version approval in
   Forge. Review and approve it only in the authorized environment.

5. Upgrade the installation after deployment if scopes or manifest changed:

   ```powershell
   forge install --non-interactive --upgrade --site <site-url> --product jira --environment <environment>
   ```

No deployment, provider configuration or live OAuth flow was executed while
implementing this subsystem. See `docs/code-intelligence-testing.md` for the
honest verification status.

## Runtime flow

1. The Jira issue panel or Rovo action invokes context discovery with the
   trusted Forge invocation context (`accountId`, `cloudId`, issue key).
2. M0 resolves Bitbucket pull requests from the Jira development context
   and user-configured repository associations stored in KVS. Associations
   are scoped by Jira issue + acting Atlassian account + cloud tenant.
3. When no explicit PR/repository link exists (or in addition to a manual
   repository association), `IssueEvidenceDiscoveryService` searches
   accessible Workspaces/repositories and matches the exact issue key in PR
   titles, descriptions, branches, branch names and commit messages. Manual
   associations remain the explicit fallback.
4. `BitbucketAuthService` verifies credentials and creates a read-only
   `BitbucketClient` through the Forge provider transport.
5. The client reads repository, pull request, commit, diff, diffstat,
   branch/commit search and selected source files through allow-listed
   `https://api.bitbucket.org/2.0/...` endpoints.
6. The diff parser, Babel AST extractor, dependency analyzer, deterministic
   risk rules and historical comparator produce bounded metadata and
   evidence references stored in `context.codeContext`.
7. Downloads are never executed; source files stay in memory and only
   bounded, redacted metadata/diff snippets are stored in the snapshot.
8. Rovo exposes `get-bitbucket-change-evidence` (preferred) and
   `analyze-code-intelligence` (compatible alias). Both return connection
   status, repositories, PR/commit references, changed files, source/symbol
   evidence, local dependencies, code risks, missing information and
   retrieval errors from the same snapshot pipeline.

### Rovo invocation compatibility and panel snapshot reuse

Forge can hide a user's external-auth grant in a Rovo action invocation
(`hasCredentials()` returns false) even though the Jira issue-panel resolver
sees the same grant. Rovo code/context actions therefore reuse a recent
panel-collected snapshot for the same account and issue (up to 60 minutes)
when the provider is not directly visible, and report the source as
`recent-panel-snapshot`. Explicit ChangeLens Disconnect still fails closed.
The panel itself returns a fresh persisted snapshot (up to 5 minutes old) on
initial load instead of repeating full M0 discovery; the Refresh button
always forces a new discovery. Oversized Rovo code-evidence responses are
compactly trimmed instead of failing outright.

### Authorization interruption handling

Forge's `requestCredentials()` intentionally throws
`NeedsAuthenticationError` (`NEEDS_AUTHENTICATION_ERR`,
`isExpectedError: true`) to launch the OAuth consent flow and stop the
current function invocation. `BitbucketAuthService.authorize()` propagates
that exception; the Custom UI `authorizeBitbucket` wrapper recognizes only
that platform error and returns a neutral `pendingAuthorization` state instead
of displaying `Unable to start Bitbucket authorization.`. Real OAuth/provider
failures still surface as safe errors. If Forge credentials already exist,
`authorize()` clears only the local ChangeLens disconnect marker and does not
restart consent.

## API coverage (read-only GET only)

| Capability | Endpoint shape | Method | Use |
| --- | --- | --- | --- |
| Authenticated user | `/2.0/user` | GET | Verify current authenticated Bitbucket account/API connectivity |
| Accessible workspaces | `/2.0/user/workspaces` | GET | Bounded automatic repository discovery when no association exists |
| Workspace repositories | `/2.0/repositories/{workspace}` | GET | List accessible repositories for issue-key discovery |
| Repository metadata | `/2.0/repositories/{workspace}/{repo}` | GET | Authorize/identify repository, default branch |
| Pull requests list | `/2.0/repositories/{workspace}/{repo}/pullrequests` | GET | Search PR titles/descriptions/branches across PR states |
| Pull request | `/2.0/repositories/{workspace}/{repo}/pullrequests/{id}` | GET | PR metadata, source/destination commits and fork repository |
| PR commits | `/2.0/repositories/{workspace}/{repo}/pullrequests/{id}/commits` | GET | Commit summaries |
| PR diff | `/2.0/repositories/{workspace}/{repo}/pullrequests/{id}/diff` | GET | Bounded unified diff parsing |
| PR diffstat | `/2.0/repositories/{workspace}/{repo}/pullrequests/{id}/diffstat` | GET | File metadata/fallback when diff absent |
| PR statuses | `/2.0/repositories/{workspace}/{repo}/pullrequests/{id}/statuses` | GET | Available to the client; not required for core context |
| Commit | `/2.0/repositories/{workspace}/{repo}/commit/{hash}` | GET | Immutable commit metadata |
| Branch | `/2.0/repositories/{workspace}/{repo}/refs/branches/{branch}` | GET | Resolve manual branch association to commit |
| Branch search | `/2.0/repositories/{workspace}/{repo}/refs/branches?q=...` | GET | Find branches naming the Jira issue key |
| Commit search | `/2.0/repositories/{workspace}/{repo}/commits?include=...` | GET | Bounded commit messages matched against the issue key |
| Source file | `/2.0/repositories/{workspace}/{repo}/src/{commit}/{path}` | GET | Bounded changed/imported source retrieval |
| Repository directory | `/2.0/repositories/{workspace}/{repo}/src/{commit}/{dir}` | GET | Bounded manual-association repository inspection |
| File history | `/2.0/repositories/{workspace}/{repo}/filehistory/{commit}/{path}` | GET | Available to the client; bounded pagination |

Security constraints on every request:

- Non-GET requests are rejected before transport (`READ_ONLY_VIOLATION`).
- URLs must be HTTPS on `api.bitbucket.org` under `/2.0/`; redirects and
  pagination links are re-validated and bounded.
- Timeouts, attempts, retry-after delay, pagination pages, request count,
  response size and content type are bounded (`config/code-intelligence.config.js`).
- 401/403/404 are not retried; 429/5xx/timeouts use bounded shared
  resilience.

## Multi-user authorization model

ChangeLens uses **individual engineer authorization**: Forge external
authentication runs as the invoking Jira user (`api.asUser().withProvider`).
One engineer's Bitbucket grant is never used for another user. Repository
associations are stored under a hash of `(issueKey, accountId, cloudId)`, and
snapshots/provider status are user scoped. Disconnect markers are scoped by
`(accountId, cloudId, installationId)`.

## Disconnect and revocation behavior

- `disconnectBitbucket` calls a provider revoke/disconnect method if one
  exists in the runtime; Forge's documented external-auth interface does not
  expose one, so fallback is local suppression.
- While disconnected, new discovery returns no code context and fails
  closed.
- Stored snapshots are immutable, so code evidence is stripped in memory
  (`context.codeContext = null`, Bitbucket graph nodes/edges removed,
  source marked unavailable) whenever panel or Rovo paths revalidate access.
- If a user revokes the grant outside ChangeLens (Atlassian connected apps),
  the next provider-backed check or connection status check fails closed and
  hides stored code evidence.
