# ChangeLens

ChangeLens is an Atlassian Forge app for Jira that helps engineers understand
the dependencies, historical failures, governance obligations, remediation
plan, verification evidence and release readiness of a Jira change.

It provides:

- A Jira issue panel (Custom UI in `static/hello-world`) with Overview, Graph,
  Assistant and Evidence tabs.
- Registered Rovo actions for M0–M5 and S1–S3, all authorized as the invoking
  user and bounded to safe response sizes.
- Optional read-only Bitbucket Cloud Code Intelligence inside M0: changed
  files, AST-extracted symbols/imports, local dependency graph, deterministic
  code risks, bounded historical comparisons, evidence and graph overlay
  (consumed additively by M1–M5, S1–S3, Rovo and the panel).
- Backend analytical modules (`src/modules/`) following the shared module
  contract in `src/shared/contracts/`.
- A single orchestrator (`src/orchestrator/analysis.orchestrator.js`) that
  runs modules in dependency order and isolates failed or unavailable inputs.

ChangeLens supports engineering decisions; it never approves or blocks a
release. Release decisions remain with authorized engineers.

## Requirements

- Node.js (Forge runtime `nodejs24.x`; root tests use the Node test runner)
- Forge CLI for validation and deployment
- Jira site with the app installed

## Setup and build

Install backend dependencies at the repository root:

```powershell
npm install
```

Install and build the panel:

```powershell
cd static/hello-world
npm install
npm run build
cd ../..
```

The manifest serves `static/hello-world/build` as the `main` resource.

## Verification

```powershell
# Backend tests (root)
npm test

# Targeted M0 context-discovery tests
node --experimental-default-type=module --test tests/context-discovery.test.mjs

# Note: keep root package.json without "type": "module". The Forge Node
# bundler miscompiles default imports when package type is module; the test
# script passes --experimental-default-type=module instead.

# Frontend tests and production build
cd static/hello-world
$env:CI = 'true'
npm test -- --watchAll=false
npm run build
cd ../..

# Forge validation
forge lint
```

Deployment and installation use the normal Forge workflow (`forge deploy`,
`forge install`). Different developers may have separate development
environments installed; do not remove or alter another developer's
installation.

## Assets schema configuration

Assets object schema, attribute and reference type names are site-specific.
The defaults are `a_software_registry`, `a_service_id` and `a_depends_on`;
override them per Forge environment when the site differs:

```powershell
forge variables set CHANGELENS_ASSETS_SCHEMA_NAMES "Software Registry" -e <environment>
forge variables set CHANGELENS_ASSETS_SERVICE_ID_ATTRIBUTES "Service ID" -e <environment>
forge variables set CHANGELENS_ASSETS_DEPENDENCY_REFERENCE_TYPES "Depends on" -e <environment>
```

Optional variables: `CHANGELENS_ASSETS_SCHEMA_IDS`,
`CHANGELENS_ASSETS_SCHEMA_DISCOVERY` (`true`/`false`) and
`CHANGELENS_ASSETS_SCHEMA_DISCOVERY_TERMS` (comma-separated, default
`software,registry`). Mapping issues are reported as warnings with the
expected and available names. The schema-discovery fallback uses the
read-only `read:cmdb-schema:jira` scope, so existing installations need
`forge install --upgrade` after deployment when that scope changes.

## Bitbucket Code Intelligence setup

The manifest declares a Forge external OAuth provider `bitbucket` with the
minimum scopes `repository` and `pullrequest`. `manifest.yml` carries the
Bitbucket OAuth consumer key as `clientId`; the consumer callback must be
`https://id.atlassian.com/outboundAuth/finish`. Configure the client secret
per environment, then deploy to an authorized environment (adding external
auth triggers a Forge major-version approval):

```powershell
forge providers configure bitbucket -e <environment>
forge deploy --non-interactive --e <environment>
forge install --non-interactive --upgrade --site <site-url> --product jira --environment <environment>
```

No tokens are stored by ChangeLens. Users connect/disconnect Bitbucket from
the Overview card (or Atlassian connected apps for full revocation), and can
add a manual workspace/repository/branch association when no Bitbucket PR is
linked to the issue. Opening the panel reuses a fresh persisted context
snapshot (5 minutes) to avoid repeating full discovery; Refresh always
rediscovers. Rovo actions reuse a recent panel-collected snapshot when the
Forge Rovo invocation cannot see the resolver's external-auth grant. See
`docs/code-intelligence-testing.md` and `docs/bitbucket-integration.md`.

## Documentation

- `docs/PROJECT_KNOWLEDGE.md` – repository architecture and milestone status
- `docs/bitbucket-integration.md` – OAuth setup, API coverage and read-only behavior
- `docs/code-intelligence-architecture.md` – M0 subsystem design and downstream integration
- `docs/code-intelligence-security.md` – identity, path/URL safety, redaction, budgets and revocation
- `docs/code-intelligence-testing.md` – automated coverage, observed results and pending live checks
- `docs/modules/` — module design notes (M2, M4, M5, S1, S2, S3)
- `docs/LIVE_VALIDATION_CHECKLIST.md` — authorized live verification procedure
- `docs/ACCESSIBILITY_CHECKLIST.md` — automated and manual accessibility checks
- `resources/rovo/prompts/changelens-agent.txt` — Rovo agent instructions
