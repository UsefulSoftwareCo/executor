# Fork delta

Every intentional difference between `ashutoshpw/executor` (`v2`) and upstream
`UsefulSoftwareCo/executor` (`v2`). Review this list at each upstream sync: drop an
entry when upstream ships the same behaviour. The fork maintains its own work and does
not send changes upstream. `bun run upstream:report` shows the current gap.

Last reviewed: 2026-12-12, sync of upstream export `39fbe4c1b` (betas 84–89).

## Self-host source repositories

The fork routes working source through local Git, a GitHub App installation or Cloudflare
Artifacts. Self-host migration 2 records per-code destinations. Preserve this ledger,
the Git HTTPS helper and both host adapters on sync. See the [operator guide](../apps/hosted/self-host/repository-providers.md).

## Sync policy

- Ordinary merges of `upstream/v2` on a `sync/v2-upstream-<date>` branch; never rebase
  or force-push `origin/v2`. Keep `rerere` on so repeated resolutions replay.
- The fork uses upstream's test system (`journeys/`, `ci/`, `lab/`, `surface/`,
  `policy/`, package `*.test.ts`). The fork's old `e2e/` tree was retired on
  2026-12-09; fork behaviour still covered only there is listed under "Coverage to port".

## Repository and release configuration (fail closed)

| Area                          | Fork behaviour                                                                                                                                                                                                          | Where                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Release destinations          | `ci release` commands and the publisher refuse any destination targeting UsefulSoftwareCo repos, packages, taps, images or `executor.sh`; product builds (`ci products`) still run                                      | `ci/src/implementation/destination.ts`, `ci/src/commands/release.ts`, `ci/src/implementation/publish.ts`                 |
| Release settings              | `EXECUTOR_RELEASE_REPOSITORY`, `EXECUTOR_NPM_PACKAGE`, `EXECUTOR_HOMEBREW_TAP`, `EXECUTOR_CONTAINER_IMAGE`, `EXECUTOR_PUBLIC_SITE_URL` default to the fork and refuse upstream targets                                  | `scripts/releases/config.ts`                                                                                             |
| npm queries                   | Published-release lookup uses the configured fork package, none by default                                                                                                                                              | `scripts/releases/published.ts`, `npm-launcher.mjs`                                                                      |
| apps package                  | Never published or compared with npm; hosts serve the checkout's framework. Version carries a `-fork.N` suffix (`0.0.1-beta.153-fork.1`)                                                                                | `scripts/releases/apps-published.ts`, `packages/apps/package.json`                                                       |
| Host protocols                | Fork protocol records 15 and 16 (blob handles, service-account grant)                                                                                                                                                   | `packages/apps/protocols/` (generated; use `bun run apps:protocols`)                                                     |
| Release notes                 | Fork release-note checks and audience rules                                                                                                                                                                             | `scripts/releases/release-notes.ts`                                                                                      |
| Secrets                       | `with:*` scripts read `.env.fork-*.op` files; `dns:deploy` uses `with:cloud`                                                                                                                                            | `package.json`                                                                                                           |
| Cloud infra                   | Alchemy stacks require the fork deployment scope and opt-in variables; GitHub ruleset and release environments only for `ashutoshpw/executor` on `v2`; fork OAuth callback origin `EXECUTOR_FORK_OAUTH_CALLBACK_ORIGIN` | `apps/hosted/cloud/alchemy.*.ts`, `src/infrastructure/deploy-settings.ts`, `src/implementation/test-stage-unreadable.ts` |
| Workspace check               | `v2` default branch, task worktrees under `~/.worktrees/ashutoshpw/executor`                                                                                                                                            | `scripts/workspace-check.sh`                                                                                             |
| Checks the export cannot pass | `exported-words`, `public-export`, `release-environments`, `release-images` report not applicable; check-docs treats export-stripped paths as present and skips `.agents/tasks` records                                 | `scripts/fork-public-export.ts`, `scripts/check.ts`, `scripts/check-docs.ts`                                             |
| Cloud Worker sizes            | `api`, `app-pages`, `dashboard`, `mcp-server`, their `*-apps` twins and `authoring` recorded with the fork features' growth (+56–124 KB each)                                                                           | `apps/hosted/cloud/worker-sizes.json`                                                                                    |
| Marketing                     | `about-executor`, `google-workspace` and `pricing` are fork notices (no hosted service or Google OAuth client)                                                                                                          | `apps/marketing/src/pages/`                                                                                              |
| Feature map                   | Fork features claimed in `fork-*` modules, every behaviour blocked until its journey is ported; fork plumbing in `fork-unclaimed.ts`                                                                                    | `journeys/src/features/*/fork-*.ts`, `journeys/src/journeys/blocked-fork.ts`, `journeys/src/fork-unclaimed.ts`           |
| Docs                          | Fork notes in `AGENTS.md`, `DEVELOPMENT.md`, `RELEASING.md`, `README.md`, self-host and release READMEs; install docs build from source with `bun run ci products build`; changelog links point at fork releases        | those files, `apps/docs/release-commands.ts`, the app-authoring `deploy.md` skill                                        |

## Product features only in the fork

- **File handles / user content**: `ctx.blobs`, signed upload/download links, `/api/file-links/*`, `executor files get|put`, MCP file resources (`executor-file://`), Files page and preview drawer (PDF, Markdown, images, CSV/TSV, Excel, HTML, audio/video, highlighted JSON/YAML/TOML with indented JSON; `sdk/text-content` decides what both the preview and `resources/read` treat as text, and `sdk/upload-content-type` what `files put` infers), retention settings, hosted `file-handle-expiry` job (every 10 min).
- **Task insights**: task and run IDs through MCP calls, argument/response recording with credential masking, admin Tasks view, Home usage insights. Kept (decided 2026-12-09): upstream's tool-call log and Activity page run side by side but lack task IDs, arguments, responses and schedule or workflow calls. See "Task and usage insights store" below.
- **Organization MCP URLs**: `/org/<handle>/mcp` with OAuth discovery, grants and pinned-organization consent. Upstream retired per-app MCP pass-through; the fork followed that on 2026-12-09.
- **Self-host**: multiple organizations, ownership transfer, publishing apps to the host's own catalog beside the upstream registry, serving the checkout's built apps framework, update notices from fork releases.
- **Flat app hostnames** (2026-12-24, self-host only): `EXECUTOR_APP_UI_HOST_FORMAT=flat` serves app pages at `<app>--<org>.<base>` so one wildcard certificate covers every organization; unset or `nested` keeps upstream's `<app>.<org>.<base>`. `appAddresses` (`apps/hosted/server/src/implementation/app-addresses.ts`) takes the format as an optional third argument that Cloud never passes, and `selfHostAppAddresses` (`apps/hosted/self-host/src/implementation/app-addresses.ts`) reads it for both self-host callers. Test: `apps/hosted/server/test/app-addresses.{test,verifies}.ts`. Drop if upstream ships the same setting.
- **Service-account JWT bearer grant** (host protocol 14+).
- **Dashboard**: command bar, theme choice, organization settings tabs (`?tab=`), retained app icons, public registry apps in Add app.
- **API**: failed tool calls answer 422 so Cloudflare keeps the tool's message.
- **Organization settings route** (2026-12-17): the dashboard settings page moved from `/org/<slug>/organization` to `/org/<slug>/settings`, and the old route is removed (file `routes/org.$organizationSlug.settings.tsx` in `apps/hosted/{cloud,self-host}/web`, regenerated `routeTree.gen.ts`, links in `apps/hosted/web` navigation, shell, command bar and pages, `document.ts`, docs under `apps/docs/content/{account,cloud/sso,organizations/*,concepts/organizations-and-access}.md`). Expect sync conflicts in upstream journey aria snapshots (`journeys/**/*.aria.yml`, mostly the settings link/URL lines) and in those docs. To re-apply after a merge: take upstream's file, replace every `/organization` settings path or link with `/settings`, keep the fork's route file name, regenerate `routeTree.gen.ts` and `worker-routes.gen.json` with the dev build, then refresh snapshots with the journeys' update flow. Journeys and feature-map entries in `journeys/src/features/organizations/` carry the new path.
- **Organization archiving** (2026-12-17): owners archive or unarchive an organization from its settings (General tab); an archived organization refuses agent connections while browser sessions still open it so it can be unarchived. No migration ledger step: Better Auth's organization table gets an optional `archivedAt` date through the `organization` plugin's `additionalFields` (`organizationArchiveSchema` in `apps/hosted/server/src/contracts/organization-archive.ts`, wired in `apps/hosted/{cloud,self-host}/src/implementation/auth-options.ts`; Better Auth adds the column from the schema). Pieces to keep when upstream touches them:
  - Endpoints `PUT` and `DELETE /api/organizations/:organization/archive` (owner role and browser session), `contracts/organization-archive.ts` and `implementation/organization-archive.ts`, registered by `hostedOrganizationArchiveHandlers` in `apps/hosted/{cloud,self-host}/src/implementation/api.ts` (and `api.today.ts`, `contracts/api.ts`, `contracts/api-apps.ts`).
  - Agent refusal: `implementation/bearer-access.ts` (OAuth and API-key bearers, `organization_archived` rejection), `implementation/mcp-oauth.ts` (`selectResource` and `checkResource`, through `implementation/archived-organization.ts`), `implementation/api-keys.ts` (no new keys) and `implementation/mcp-connections.ts` (saved MCP connections suspended).
  - Wire additions: `OrganizationForbidden.archived` (optional organization name, with `organizationArchivedPresentation`) in `contracts/organization.ts`, and `McpForbidden.organization` plus the `organization_archived` reason in `contracts/mcp.ts`. Cloud's `onboarding-store.ts` and `contracts/onboarding.ts` also select and decode `archivedAt`.
  - Tests: `apps/hosted/server/test/hosted/{archived-organization,organization-archive}.{test,verifies}.ts` with `breaks/*`, journeys `fork-organization-archive.*` and feature `connections/fork-archived-organization.ts`.
- **All organizations page** (2026-12-17): `/org` (`routes/org.index.tsx` in cloud and self-host web, `apps/hosted/web/src/implementation/pages/organizations.tsx`) lists active and archived organizations. The organization switcher, the command bar's organization entries and the last-organization restore skip archived organizations (`organizationArchived` in `apps/hosted/web/src/contracts/organization.ts`, used by `components/organization.tsx`, `shell.tsx` and `command-bar.tsx`); an archived-organization banner shows in the shell. Feature entry `organizations/organizations-list.ts`. The OAuth consent (`pages/mcp-authorize.tsx`), CLI device approval (`pages/device.tsx`) and new API-token scope (`pages/tokens.tsx`) pickers skip archived organizations, and client-side `ResumeOrganization` waits for the organization list before resuming (journeys `fork-organization-archive.{consent,token-scope,front-page}-*`; the device case lives in `cli-sign-in.archived-*` because Cloud CLI sign-ins must stay in that journey file).
- **Cloud route rules**: `apps/hosted/cloud/web/cloudflare-routes.ts` drops a `run_worker_first` pattern that a `/*` wildcard already covers (such as `/org/` beside `/org/*`), because Cloudflare rejects redundant rules once `/org` exists as a route. Re-check on sync; drop it if upstream filters the same way.

## CLI sign-in

Converged on upstream's single sign-in (decided 2026-12-09); `executor apps login` is kept as
an alias. What is left of the fork here:

- `executor apps login` runs the same `toolsSignIn` as `executor login` (same flags, same host
  handling, same output). `loginHost` and `toolsSignIn` are exported from
  `packages/app-management/src/tools-cli.ts` for it; the alias is in
  `packages/app-management/src/cli.ts`. Drop both once habits and docs no longer name it.
- `packages/app-management/src/implementation/node-auth.ts`, `hosts.ts` and the `LoginFailed`
  error are identical to upstream's; `cli.ts` differs from upstream only in the fork's other
  features (skills, files, `ExecutorApi`, the alias).
- A sign-in approved with fewer tools than "All apps" blocks creating, publishing and
  deploying apps and file transfer (the server already requires it; no server change).
- Journeys `cli-sign-in.apps-login-{self-host,cloud,bad-host}` approve the device code through
  `/api/auth/device/decide` (no browser) and prove the alias; behaviors `apps-login-alias` and
  `apps-login-invalid-host` sit in upstream's `sign-in.cli-sign-in` feature (a journey's
  behaviors must belong to its feature, and Cloud sign-ins must live in `cli-sign-in.journey.ts`).
  The harness also treats `apps login` as a sign-in when it claims the Cloud keyring.

## Migration reconciliation

Fork and upstream shipped different steps under the same IDs. Planners pick the plan
from the names recorded in the ledger; no shipped step is renumbered.

- **Hosted** (`apps/hosted/server/src/implementation/migrations.ts`): both existing fork
  ledgers (1–14 then 15–18, and the older origin layout 15–19) are unchanged; upstream's
  `oauth_token_indexes` runs as ID 20 after them. Upstream-origin databases
  (row 10 `group_account_connections`) run upstream 11/13 if missing, then the fork's
  steps at IDs 21–27. Unknown ledgers stop with `UnsupportedHostedMigrationLedger`.
  Fork step 29 `account_access_defaults` gives `hosted_account_access.kind` the default
  `'personal'` and drops NOT NULL on `hosted_connection_access.destination`, so upstream's
  inserts (betas 84–89 omit both columns) work. It is the relaxation half of upstream's
  `15_drop_personal_accounts_backup`; the fork never runs upstream's drops (14, 16) because its
  compatibility triggers (steps 26–27) and older servers still use those columns. An
  upstream-origin ledger that already ran 14–16 is accepted and skips 26, 27 and 29; one holding
  both 26/27 and 14–16 is refused. A rollback below 29 needs planners that accept row 29.
- **Local** (`apps/local/server/src/implementation/storage.ts`): fork `3_file_handles`,
  upstream's tool-call table as `4_tool_calls`; an upstream-first store (ID 3 = tool calls)
  gets file handles at ID 4.

## Packages the fork keeps after upstream removed them

- `packages/app-registry` (upstream deleted it on 2026-12-10, after moving listings to atproto):
  self-host's own catalog (`makeRegistryStorage`, `Publishers`) still stores listings there.
  Drop it once the own catalog moves to `packages/app-atproto`.

## Coverage to port into upstream's test system

The retired `e2e/` scenarios covered these fork behaviours; port them as journeys or
`*.verifies.ts` surface tests (`bun run tests`, `bun run tests:break <id>`):

- Hosted and local migration ledgers above (fork, origin, upstream-origin, repeat runs).
- File handles: uploads/downloads, ranges, links, MCP resources, files CLI, previews.
- Task insights recording, masking, access and resumed approvals.
- Organization MCP URLs as OAuth resources; refusals.
- Self-host publishing, own framework version, multi-organization, ownership transfer.
- Release fail-closed guards and fork release-note rules.

## Open decisions (recommendations, 2026-12-09)

- **Decided and done (2026-12-09): `executor apps login` → converge on upstream's single
  `executor login`.** The fork's second OAuth resource for the CLI
  (`/.well-known/oauth-protected-resource/api`, `registrySession`, `registryLogin`) is gone;
  app commands reuse the `executor login` token through `appManagementSession`, as upstream
  does, and old "Executor Registry" credentials are deleted on login and logout. See "CLI
  sign-in" below.
- **Decided and done (2026-12-09): keep task and usage insights.** They are a must for this fork,
  so they now run on the fork's own SQL store on Cloud and self-host instead of retiring in favour
  of upstream's tool-call log. See "Task and usage insights store".
- **Keep** (no upstream equivalent, working and now covered): file handles / user content, release
  fail-closed guards, self-host own catalog, `executor apps skills`, organization MCP URLs,
  migration reconciliation.

## Task and usage insights store

- One fork-owned table, `hosted_usage_tool_calls`, in the hosted database (Postgres on Cloud,
  PGlite on self-host), written by `makeSqlUsageStore`
  (`apps/hosted/server/src/implementation/usage-store.ts`). It implements the existing
  `UsageStore` interface, so the `/tasks`, `/usage` and settings handlers are unchanged. A call's
  record is written before the call answers. DuckDB and `usage.duckdb` are gone; old self-host
  DuckDB files are abandoned (they never loaded under workerd).
- Migration step 28, `usage_records` (`usage-schema.ts`), is accepted by both ledger planners in
  `migrations.ts`, for the fork, older-fork and upstream-origin ledgers. It ships in two releases
  for rollback safety: commit `35593cc93` only teaches the planners to accept a ledger row 28;
  the next commit adds the step. Deploy the first before the second.
- Retention: rows older than 90 days are deleted, and arguments and responses are scrubbed after
  each organization's chosen retention, by `maintainUsageRecords`: in Cloud's every-5-minutes
  `tool-call-log` job (`apps/hosted/cloud/src/main.ts`, `main-apps.ts`) and self-host's hourly
  job (`executor-services.ts`).
- Cloud now provides `UsageStore` and `AutomationToolObservation` in `product-services.ts`, so
  schedule and workflow calls are counted there too, as on self-host.
- Cloud serves the dashboard at `/org/<slug>` (Home) instead of upstream's redirect to
  `/org/<slug>/apps`, so opening or reloading Home does not land on Apps.
- Upstream does not have these columns in `hosted_tool_calls`; re-check at each sync whether
  upstream's log gains task IDs, arguments, responses or schedule and workflow calls.

## Test coverage status (2026-12-09)

- Journeys: `fork-files.*` (Local, Cloud, self-host, CLI on Local and self-host, MCP), `fork-files-web.*` (Files page and
  file lifetime in the Cloud and self-host dashboards), `fork-insights.*` (Cloud and self-host
  settings API, tasks, usage, members' own usage, MCP task IDs), `fork-insights-web.*` (Tasks
  list and detail, Home usage and its empty state, members' own usage, the Task insights tab,
  Tasks refuses members), `fork-catalog-skills.*` (apps
  skills; self-host public registry). In-process: `local-storage-ledgers`,
  `ci-hosted-migration-ledgers`, `ci-release-destinations`.
- Still blocked, with seams in `journeys/src/journeys/blocked-fork.ts`: a task's linked files and
  turning recording off deleting stored arguments (not yet journeyed), Download
  on the Files page (the page never settles afterwards), expired-file and TTY CLI cases (harness), own catalog's upstream
  layering (no registry stand-in for self-host's upstream, so own-listings-only cannot be proven;
  map names Local where only self-host layers).
- Hosted conformance snapshots (`apps/hosted/server/test/hosted/__snapshots__/*/hosted-api-conformance.txt`)
  were merged as JSON at the 2026-12-12 sync without a `bun run test:hosted` run, which needs
  Docker; refresh them with `bun run test:hosted <path> -u` where Docker is available.
