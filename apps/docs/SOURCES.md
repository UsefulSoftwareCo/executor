# Documentation source citations

This file is internal authoring metadata and is not published (it sits outside
`apps/docs/content/`). Source references correspond to CLI/desktop
`2.0.0-beta.79` (commit `6a3b0129e4`) and deployed Executor Cloud unless noted
otherwise.

## Getting started & desktop

- `/docs/quickstart` (`apps/docs/content/quickstart.md`)
  - Entry skill & MCP tools: `packages/app-templates/executor/skills/executor/SKILL.md`, `packages/mcp/src/contracts/tools.ts`, `packages/mcp/src/contracts/skills.ts`, `packages/mcp/src/contracts/execute.ts`
  - Cloud onboarding & dashboard flow: `apps/hosted/cloud/web/src/implementation/components/team-setup.tsx`, `apps/hosted/cloud/src/implementation/onboarding.ts`, `apps/hosted/web/src/implementation/pages/agent-setup.tsx`, `apps/hosted/web/src/implementation/pages/accounts-setup.tsx`, `packages/ui/src/implementation/dashboard/app-accounts.tsx`
  - Local install, launcher, service & key storage: `apps/cli/package.json`, `scripts/releases/npm-launcher.mjs`, `apps/docs/public/install.sh`, `apps/docs/public/install.ps1`, `apps/local/server/src/contracts/service.ts`, `apps/local/server/src/implementation/bootstrap.ts`, `apps/local/server/src/implementation/launcher.ts`, `apps/local/server/src/implementation/server.ts`, `apps/local/server/src/implementation/mcp.ts`
  - Self-host MCP route: `apps/hosted/self-host/src/implementation/routes.ts`, `apps/hosted/web/src/implementation/pages/connect.tsx`
  - CLI verification test: `e2e/tests/cli-tool-commands.spec.ts`

- `/docs/desktop` (`apps/docs/content/desktop.md`)
  - Welcome screen, accounts & sidebar switcher: `apps/local/desktop/src/implementation/pages.ts`, `apps/local/desktop/src/implementation/accounts.ts`, `apps/local/web/src/implementation/app.tsx`, `apps/hosted/web/src/implementation/components/dashboard-frame.tsx`
  - Hosted server sign-in, TLS & Linux storage warning: `apps/local/desktop/src/implementation/hosted-servers.ts`
  - Shared data dir, menus, updates, recovery & reset: `apps/local/desktop/src/main.ts`, `scripts/releases/standalone-entry.ts`, `apps/local/desktop/src/implementation/updates.ts`, `apps/local/desktop/src/implementation/connection.ts`, `apps/local/desktop/src/implementation/recovery.ts`, `apps/local/desktop/src/implementation/reset.ts`
  - Diagnostics export & manifest excerpt: `apps/local/desktop/src/implementation/diagnostics.ts`, `e2e/tests/desktop-release.spec.ts`

## Apps

- `/docs/apps/add` (`apps/docs/content/apps/add.md`)
  - Dashboard Add app & catalog: `packages/ui/src/implementation/dashboard/add-app.tsx`, `packages/ui/src/implementation/dashboard/catalog.tsx`, `packages/catalog/src/contracts/catalog.ts`, `apps/local/server/src/implementation/dashboard.ts`
  - Remote MCP server import: `packages/ui/src/implementation/dashboard/custom-app.tsx`, `packages/catalog/src/contracts/imports.ts`, `packages/catalog/src/implementation/mcp.ts`, `apps/local/web/src/implementation/components/add-app.tsx`, `apps/hosted/web/src/implementation/components/add-app.tsx`
  - From scratch agent setup & permissions: `packages/ui/src/implementation/dashboard/agent-setup.tsx`, `packages/ui/src/implementation/dashboard/scoped-connections.tsx`, `apps/hosted/web/src/implementation/components/grant-choices.tsx`, `packages/app-management/src/http.ts`, `apps/hosted/server/src/app-management.ts`
  - CLI commands & host selection: `packages/app-management/src/cli.ts`, `packages/app-management/src/implementation/hosts.ts`, `packages/app-management/src/implementation/node-auth.ts`
  - Hello app example: `packages/app-templates/executor/skills/app-authoring/tools.md`

- `/docs/apps/publish` (`apps/docs/content/apps/publish.md`)
  - Registry validation, limits & snapshot resolution: `packages/sdk/src/contracts/registry.ts`, `packages/sdk/src/implementation/registry.ts`, `packages/sdk/src/contracts/source.ts`
  - Hosted publish permissions & UI: `apps/hosted/server/src/app-management.ts`, `packages/app-management/src/http.ts`, `apps/hosted/web/src/implementation/pages/app-detail.tsx`, `apps/local/web/src/implementation/pages/app-detail.tsx`, `packages/ui/src/implementation/dashboard/publish-app.tsx`
  - CLI publish, catalog, install & host selection: `packages/app-management/src/cli.ts`, `packages/app-management/src/implementation/hosts.ts`, `packages/app-management/src/implementation/node-auth.ts`, `apps/local/server/src/implementation/server.ts`, `apps/hosted/self-host/src/implementation/executor-services.ts`
  - End-to-end publish/install sequence (current `main`): `journeys/test/hosted-publish.journey.ts`, `journeys/test/cli-sign-in.journey.ts`

- `/docs/apps/source-and-git` (`apps/docs/content/apps/source-and-git.md`)
  - Dashboard Source tab & History: `packages/ui/src/implementation/dashboard/app-workspace.tsx`, `packages/app-management/src/implementation/source-display.ts`, `packages/app-source/src/implementation/git-repositories.ts`, `packages/app-source/src/implementation/protected-git.ts`
  - CLI Git, credential helper & snapshot commands: `packages/app-management/src/cli.ts`, `packages/app-management/src/http.ts`, `packages/app-management/src/implementation/hosts.ts`, `packages/app-management/src/implementation/node-auth.ts`, `apps/local/server/src/implementation/app-management.ts`, `apps/hosted/cloud/src/infrastructure/stage.ts`
  - End-to-end Git & CLI deploy fixtures: `e2e/tests/app-git-remotes.spec.ts`, `e2e/support/apps-cli.ts`, `e2e/tests/local-apps-cli.spec.ts`

- `/docs/apps/executor-app` (`apps/docs/content/apps/executor-app.md`)
  - Built-in app & managed key eligibility/renewal: `apps/hosted/server/src/implementation/organization-defaults.ts`, `apps/hosted/server/src/implementation/managed-key-eligibility.ts`, `apps/hosted/server/src/implementation/managed-executor-key.ts`, `apps/hosted/server/src/implementation/executor-app.ts`, `apps/hosted/cloud/src/implementation/default-app.ts`, `apps/hosted/self-host/src/implementation/executor-services.ts`, `e2e/tests/executor-managed-key.spec.ts`
  - Local built-in app & management surface: `apps/local/server/src/implementation/executor-app.ts`, `apps/local/server/src/contracts/management.ts`, `apps/local/server/src/contracts/app-management.ts`, `packages/app-management/src/contracts/api.ts`
  - Hosted API & tokens: `apps/hosted/server/src/contracts/api.ts`, `apps/hosted/server/src/contracts/apps.ts`, `apps/hosted/server/src/contracts/organization.ts`, `apps/hosted/web/src/implementation/pages/tokens.tsx`
  - Feedback tool: `apps/hosted/server/src/implementation/feedback.ts`, `apps/hosted/cloud/src/implementation/product-analytics.ts`, `apps/hosted/self-host/src/implementation/product-analytics.ts`, `apps/local/server/src/implementation/server.ts`
  - Entry skill & catalog example: `packages/app-templates/executor/skills/executor/SKILL.md`

## Automation

- `/docs/workflows` (`apps/docs/content/workflows.md`)
  - Workflow API, SQL transactions & limits: `packages/apps/src/contracts/workflows.ts`, `packages/apps/src/implementation/workflows.ts`, `packages/apps/src/contracts/sql.ts`, `packages/apps/src/implementation/sql.ts`, `packages/apps/src/contracts/context.ts`, `packages/apps/src/implementation/workflow-context.ts`, `packages/sdk/src/implementation/workflows.ts`
  - Dashboard & hosted access checks: `packages/ui/src/implementation/dashboard/app-workflows.tsx`, `apps/hosted/server/src/implementation/workflows.ts`, `apps/hosted/server/src/implementation/workflow-access.ts`, `apps/hosted/server/src/implementation/access.ts`
  - Example adapted from: `e2e/support/workflow-app.ts`

- `/docs/schedules` (`apps/docs/content/schedules.md`)
  - Schedule constructors, validation & dispatcher: `packages/apps/src/contracts/schedules.ts`, `packages/apps/src/implementation/schedules.ts`, `packages/apps/src/implementation/operations.ts`, `packages/sdk/src/implementation/schedules.ts`, `packages/sdk/src/implementation/tool-approvals.ts`
  - Dashboard & permissions: `packages/ui/src/implementation/dashboard/schedules.tsx`, `apps/hosted/server/src/implementation/schedules.ts`, `apps/hosted/server/src/implementation/access.ts`, `apps/local/server/src/implementation/schedules.ts`
  - Example adapted from: `e2e/tests/app-schedules.spec.ts`, `e2e/tests/local-schedules.spec.ts`, `e2e/tests/scheduled-run-redeploy.spec.ts`

- `/docs/webhooks` (`apps/docs/content/webhooks.md`)
  - Webhook contracts, runtime & limits: `packages/apps/src/contracts/webhooks.ts`, `packages/apps/src/contracts/webhook-protocol.ts`, `packages/apps/src/index.ts`, `packages/sdk/src/implementation/webhooks.ts`, `packages/sdk/src/implementation/webhook-http.ts`, `packages/sdk/src/implementation/webhook-sources.ts`
  - Origins & service config: `apps/hosted/cloud/src/infrastructure/executor.ts`, `apps/hosted/self-host/src/implementation/bootstrap.ts`, `apps/hosted/self-host/src/implementation/executor-services.ts`, `apps/local/server/src/contracts/config.ts`, `apps/local/server/src/implementation/service-settings.ts`
  - Dashboard setup & authorization: `packages/ui/src/implementation/dashboard/webhooks.tsx`, `packages/ui/src/implementation/dashboard/webhook-setup.tsx`, `apps/hosted/server/src/implementation/webhook-setup.ts`, `apps/hosted/server/src/implementation/webhooks.ts`, `apps/local/server/src/implementation/webhook-setup.ts`
  - HMAC verification & manual setup example adapted from: `playground/demo-apps/issue-mail/webhooks.ts`, `packages/app-templates/executor/skills/app-authoring/webhooks.md`, `e2e/tests/app-account-webhooks.spec.ts`

## Skills & Cloud SSO

- `/docs/skills` (`apps/docs/content/skills.md`)
  - Skill loaders, router instructions & cache: `packages/apps/src/skills.ts`, `packages/apps/src/contracts/skills.ts`, `packages/apps/src/implementation/skills.ts`, `packages/apps/src/implementation/skill-files.ts`, `packages/apps/src/implementation/router-catalog.ts`, `packages/apps/src/implementation/host.ts`, `packages/apps/src/implementation/catalog-cache.ts`
  - MCP `skills` tool & Skills extension: `packages/mcp/src/contracts/skills.ts`, `packages/mcp/src/implementation/skills.ts`, `packages/mcp/src/implementation/skill-catalog.ts`, `packages/sdk/src/implementation/skills.ts`, `packages/sdk/src/implementation/declarations.ts`
  - Dashboard editor & reader: `packages/ui/src/implementation/dashboard/skill-workspace.tsx`, `packages/ui/src/implementation/dashboard/skill-editor.tsx`, `packages/ui/src/implementation/dashboard/app-skills.tsx`
  - CLI & examples: `packages/app-management/src/tools-cli.ts`, `packages/app-management/src/cli.ts`, `e2e/tests/mcp-skills-extension.spec.ts`, `e2e/tests/skill-folder.spec.ts`, `e2e/tests/dynamic-skills.spec.ts`, `e2e/tests/cli-tool-commands.spec.ts`

- `/docs/cloud/sso` (`apps/docs/content/cloud/sso.md`)
  - Cloud SSO plugin, provisioning, encryption & SAML config: `apps/hosted/cloud/src/implementation/sso.ts`, `apps/hosted/cloud/src/implementation/auth-options.ts`, `apps/hosted/cloud/src/implementation/billing.ts`
  - Cloud UI & sign-in flows: `apps/hosted/cloud/web/src/implementation/components/sso-settings.tsx`, `apps/hosted/cloud/web/src/contracts/sso.ts`, `apps/hosted/cloud/web/src/contracts/auth.ts`, `apps/hosted/cloud/web/src/implementation/routes/org.$organizationSlug.organization.tsx`
  - Self-host OIDC reference: `apps/hosted/self-host/src/implementation/auth-options.ts`
  - End-to-end tests: `e2e/tests/cloud-sso.spec.ts`, `apps/hosted/testing/sso-idp.ts`

## Eval-gap updates (batch 6, commit `08af729f63`)

- `/docs/connect-an-account` (`apps/docs/content/connect-an-account.mdx`)
  - Accounts table **Added** column & health dots: `packages/ui/src/implementation/dashboard/accounts.tsx`
  - **Check health** action & **Account health** / **Check now** dialog: `apps/hosted/web/src/implementation/pages/account-actions.tsx`, `apps/local/web/src/implementation/pages/account-actions.tsx`, `packages/ui/src/implementation/dashboard/account-health.tsx`

- `/docs/run/cli/upgrade` (`apps/docs/content/run/cli/upgrade.md`) & `/docs/mcp` (`apps/docs/content/mcp.md`)
  - Cloud v1 legacy MCP URLs as separate RFC 9728 OAuth resources: `apps/hosted/cloud/src/implementation/v1-legacy-mcp.ts`

- `/docs/mcp/events` (`apps/docs/content/mcp/events.md`)
  - `executor.app_event` subscription: `packages/mcp/src/implementation/events.ts`
  - Delivery attempts, retry window, and discard on throw / SQL rollback: `packages/sdk/src/contracts/events.ts`, `packages/sdk/src/implementation/events.ts`, `packages/apps/src/implementation/events.ts`, `packages/apps/src/implementation/host.ts`, `packages/apps/src/implementation/sql.ts`

- `/docs/account` (`apps/docs/content/account.md`)
  - **Sign out** from the sidebar, entry screen, or organization setup: `apps/hosted/web/src/implementation/components/auth.tsx`, `apps/hosted/web/src/implementation/components/entry.tsx`, `apps/hosted/web/src/implementation/components/setup-page.tsx`
  - Sidebar **Feedback** / **Docs** / **Star on GitHub** & Cloud **Get support** dialog: `packages/ui/src/implementation/dashboard/shell.tsx`, `packages/ui/src/implementation/dashboard/support-dialog.tsx`, `apps/hosted/cloud/web/src/implementation/components/support.tsx`, `apps/hosted/cloud/web/src/implementation/routes/org.$organizationSlug.tsx`, `apps/hosted/cloud/web/src/implementation/routes/account.tsx`

- `/docs/run/self-host` (`apps/docs/content/run/self-host.mdx`) & `/docs/run/self-host/deploy` (`apps/docs/content/run/self-host/deploy.mdx`)
  - `EXECUTOR_APP_UI_BASE_URL` bare HTTPS domain validation and `ui/index.html` (`no_ui` / `no_app_domain`): `apps/hosted/server/src/contracts/app-ui.ts`, `apps/hosted/server/src/implementation/app-ui.ts`, `apps/hosted/self-host/src/contracts/config.ts`, `packages/apps/src/contracts/ui.ts`

- `/docs/security/credentials` (`apps/docs/content/security/credentials.md`)
  - Connect-time `allowedHosts` recorded on account and intersected on invocation: `packages/sdk/src/implementation/connection-target.ts`, `packages/sdk/src/implementation/provider.ts`

- `/docs/quickstart` (`apps/docs/content/quickstart.md`), `/docs/organizations/settings` (`apps/docs/content/organizations/settings.md`), `/docs/run/self-host/sign-in-and-sso` (`apps/docs/content/run/self-host/sign-in-and-sso.md`), `/docs/run/self-host/oauth-clients` (`apps/docs/content/run/self-host/oauth-clients.md`)
  - Organization setup steps and **Skip for now**: `apps/hosted/web/src/implementation/components/setup-page.tsx`, `apps/hosted/web/src/implementation/components/setup-sequence.tsx`, `apps/hosted/web/src/implementation/pages/agent-setup.tsx`, `apps/hosted/web/src/implementation/pages/accounts-setup.tsx`
  - Self-host operator OAuth clients vs sign-in methods: `apps/hosted/self-host/src/implementation/executor-services.ts`, `apps/hosted/self-host/src/implementation/auth-options.ts`

- `/docs/apps/add` (`apps/docs/content/apps/add.md`), `/docs/apps/executor-app` (`apps/docs/content/apps/executor-app.md`), `/docs/concepts/apps-and-versions` (`apps/docs/content/concepts/apps-and-versions.md`), `/docs/run/cli/background-server` (`apps/docs/content/run/cli/background-server.md`)
  - Catalog `EXECUTOR_CATALOG_URL`, Local `/dashboard/api/catalog`, name-collision dialog, and `organization.catalog` → `apps.install`: `packages/catalog/src/contracts/catalog.ts`, `packages/catalog/src/implementation/catalog.ts`, `apps/local/server/src/contracts/dashboard.ts`, `packages/ui/src/implementation/dashboard/catalog.tsx`, `apps/hosted/server/src/contracts/organization.ts`, `apps/hosted/server/src/contracts/apps.ts`, `apps/hosted/server/src/implementation/executor-app.ts`

- `/docs/build` (`apps/docs/content/authoring/index.mdx`)
  - `executor apps create` saves source without building or running: `packages/app-management/src/cli.ts`, `packages/sdk/src/implementation/app-authoring.ts`

## Eval-gap updates (batch 7, Cloud source `5fd09139d9`, CLI and Self-host release `08af729f63`)

Cloud deployed `0a1a723b73`, which contains the cited Cloud code. Desktop, the app framework, and the shared runtime are cited at `08af729f63`. Cloud-only runtime and infrastructure references below use the deployed revision.

- `/docs/where-to-run` (`apps/docs/content/where-to-run.md`) and `/docs/account` (`apps/docs/content/account.md`)
  - Cloud organization dashboard and separate Account settings shell: `apps/hosted/cloud/web/src/implementation/routes/org.$organizationSlug.tsx:28–43`, `apps/hosted/cloud/web/src/implementation/routes/account.tsx:14–22`, `apps/hosted/web/src/implementation/components/account.tsx:93–112`.
  - Cloud **What's new** label, grouping, and sidebar placement: `apps/hosted/cloud/web/src/implementation/components/whats-new.tsx:13–49`, `packages/ui/src/implementation/dashboard/sidebar-news.tsx:38–59`, `packages/ui/src/implementation/dashboard/shell.tsx:83–114,131–157,167–191`.
  - Release notes bundled for the deployed revision: `scripts/releases/release-notes.ts:36–37,627–642,684–706`, `packages/utils/src/release-notes.ts:53`.
- `/docs/desktop` (`apps/docs/content/desktop.md`) and `/docs/desktop/troubleshooting` (`apps/docs/content/desktop/troubleshooting.md`)
  - Update scheduling and quit behavior: `apps/local/desktop/src/implementation/updates.ts:14–15,31–49,108–152`.
  - Native dialogs and manual packages: `apps/local/desktop/src/implementation/updates.ts:52–65,83–88,114–143`.
  - Application menu, updater activation, and restart: `apps/local/desktop/src/main.ts:144,386–390,706–729,773–782,902–911,978–999`.
  - Dashboard card, optional release notes, and restart link: `apps/local/web/src/implementation/desktop-update.tsx:35–81,103–107`, `apps/local/web/src/implementation/app.tsx:130–137`, `packages/ui/src/implementation/dashboard/sidebar-news.tsx:38–59`.
- `/docs/build/input-and-approvals` (`apps/docs/content/authoring/input-and-approvals.md`)
  - Consent labels and MCP delivery modes: `packages/ui/src/implementation/dashboard/mcp-consent.tsx:258–282,297–313`, `packages/mcp/src/implementation/server.ts:183–209`.
  - Interactive input delivery and upstream MCP form validation: `packages/apps/src/implementation/host.ts:521–530,597–620`, `packages/apps/src/implementation/elicitation.ts:15–23,47–60`, `packages/apps/src/implementation/mcp-call.ts:113–149,161–174`. See the automation references below for each handler.
- `/docs/schedules` (`apps/docs/content/schedules.md`)
  - Approval options, tool invocation, and run history: `packages/ui/src/implementation/dashboard/schedules.tsx:375–377,604–606`, `packages/sdk/src/implementation/schedules.ts:41–44,200–218,585–606,698–708,861–884,932–949`, `packages/sdk/src/implementation/tools.ts:559–570,1479–1493,1637–1655`, `packages/sdk/src/contracts/tools.ts:382–391`, `packages/sdk/src/contracts/schedules.ts:93–107`.
- `/docs/webhooks` (`apps/docs/content/webhooks.md`)
  - Handler context and callback response: `packages/apps/src/contracts/context.ts:85–89`, `packages/apps/src/implementation/host.ts:784–808`, `packages/apps/src/implementation/webhooks.ts:120,137–154,170–174,196–197`.
- `/docs/workflows` (`apps/docs/content/workflows.md`)
  - Workflow body and step context, waits, approval failures, and retries: `packages/apps/src/contracts/workflows.ts:174–222`, `packages/apps/src/implementation/workflow-context.ts:157–191,195–235`, `packages/apps/src/implementation/host.ts:706–731,870–883`, `packages/sdk/src/implementation/workflows.ts:67–69,98–108,264–332,365–384`, `packages/sdk/src/implementation/workerd-entry.ts:535–555`, Cloud `apps/hosted/cloud/src/infrastructure/workflows.ts:78–105`.
- `/docs/organizations/members` (`apps/docs/content/organizations/members.md`), `/docs/connect-an-account` (`apps/docs/content/connect-an-account.mdx`), and `/docs/security/credentials` (`apps/docs/content/security/credentials.md`)
  - **Accounts** directory and ownership checks: `apps/hosted/web/src/implementation/pages/accounts.tsx:45–52`, `apps/hosted/web/src/contracts/resource-access.ts:105–145`, `apps/hosted/server/src/implementation/resource-access.ts:69–103`, `apps/hosted/server/src/implementation/organization.ts:278–303`, `apps/hosted/server/src/implementation/resource-policy.ts:317–329`, `apps/hosted/server/src/implementation/proofs/account-access.ts:25–52`, `apps/hosted/server/src/implementation/accounts.ts:75–181`.
  - App read, use, and edit permissions, account lists, and unlink prompt: `apps/hosted/server/src/implementation/resource-policy.ts:59–77,388–403`, `apps/hosted/server/src/implementation/app-account-links.ts:83–107,123–132,222–301`, `apps/hosted/web/src/implementation/pages/app-detail.tsx:225–241,449–458`, `packages/sdk/src/contracts/account.ts:13–23,69–74`, `packages/ui/src/implementation/dashboard/app-accounts.tsx:148–163,199–210,653–669,849–864`, `apps/hosted/web/src/contracts/accounts.ts:91–102`.
  - Activity visibility, search, and account label: `apps/hosted/server/src/implementation/tool-call-log.ts:41,295–312,465–482`, `apps/hosted/server/src/implementation/tool-call-log-reads.ts:34–45,221–297`, `apps/hosted/web/src/implementation/pages/activity.tsx:216–224,1348–1363`.
  - Related shared handlers reviewed for the account visibility scope: `apps/hosted/server/src/implementation/schedules.ts:129–137`, `apps/hosted/server/src/implementation/webhooks.ts:123–131`, `apps/hosted/self-host/src/implementation/api.ts:11–16`.
- `/docs/mcp/code-mode` (`apps/docs/content/mcp/code-mode.md`)
  - Runtime, search, and describe defaults and schemas: `packages/mcp/src/contracts/execute.ts:22–28,189–191,264–295,321–329,369–378`, Effect `effect/src/Schema.ts:8615–8619`, `packages/mcp/src/implementation/execute.ts:326–337,467–601,1435–1463`.
  - Interpreter globals: [pinned interpreter, dist/interpreter/runtime.js, lines 158–197](https://unpkg.com/@opencode-ai/codemode@0.0.0-dev-19272/dist/interpreter/runtime.js), `patches/codemode-host-search.md:3–18`.
  - Cooperative deadline, active time, and product configuration: `packages/mcp/src/implementation/execute.ts:1403–1429,1479–1484`, `packages/mcp/src/implementation/executions.ts:538–600,680–692`, `apps/local/server/src/contracts/config.ts:51–58`, `apps/hosted/self-host/src/mcp.ts:37–46`, Cloud `apps/hosted/cloud/src/infrastructure/mcp-session.ts:80–85` and `apps/hosted/server/src/implementation/mcp-http.ts:146–162`.
  - Workers RPC value limit and Cloud isolate memory: `packages/sdk/src/contracts/tools.ts:1731–1732,1796–1803`, `e2e/tests/mcp-large-result.spec.ts:244–248`, Cloud `apps/hosted/cloud/src/implementation/mcp-forward.ts:42–77`.

## Eval-gap updates (batch 8, Cloud source `25254cdc1c`, CLI, Local, Desktop, and Self-host release `08af729f63`)

- `/docs/security/credentials` (`apps/docs/content/security/credentials.md`) and `/docs/run/cli/background-server` (`apps/docs/content/run/cli/background-server.md`)
  - Local loopback listener and forwarded HTTPS origin, route-specific browser checks and OAuth navigation exception, management and Git authentication, MCP authorization, and dashboard session cookies and approval answers: `apps/local/server/src/node.ts:49–68`, `apps/local/server/src/contracts/config.ts:6–15,43–49`, `apps/local/server/src/implementation/auth.ts:142–145,161–240`, `apps/local/server/src/implementation/server.ts:293–300,391–406,484–542`, `apps/local/server/src/implementation/app-management.ts:46–97`, `apps/local/server/src/implementation/mcp.ts:209–256`, `apps/local/server/src/implementation/dashboard.ts:69–94`, `apps/local/server/src/implementation/mcp-approvals.ts:25–35`, `apps/local/server/src/implementation/mcp-oauth.ts:194–201,232–254`.
- `/docs/apps/executor-app` (`apps/docs/content/apps/executor-app.md`) and `/docs/approvals` (`apps/docs/content/approvals.md`)
  - Built-in `executor` app OpenAPI wrapping (`liveOpenapiRouter`) with no Executor approval rule, management mutations, browser-only operations, deletion guards, and account read responses: Local `apps/local/server/src/implementation/executor-app-source.ts:20–42`, `apps/local/server/src/contracts/management.ts:27–67`, `apps/local/server/src/implementation/server.ts:305–320`, `apps/local/server/src/implementation/app-accounts.ts:464–473,595–599`, `packages/apps/src/implementation/openapi-source.ts:514–528`, `packages/sdk/src/contracts/apps.ts:619,665,690`, `packages/sdk/src/contracts/workflows.ts:112,147`, `packages/sdk/src/contracts/account.ts:13–30,374`, `packages/sdk/src/contracts/webhooks.ts:383,424`, `packages/sdk/src/contracts/schedules.ts:292`, `packages/sdk/src/implementation/apps.ts:788–803`, `packages/sdk/src/implementation/accounts.ts:250–259`; Hosted (Cloud `25254cdc1c`) `apps/hosted/server/src/implementation/executor-app.ts:9–39`, `apps/hosted/server/src/contracts/apps.ts:117,132,182`, `apps/hosted/server/src/contracts/workflows.ts:26,63`, `apps/hosted/server/src/contracts/app-data.ts:26,36`, `apps/hosted/server/src/contracts/accounts.ts:149–156,191`, `apps/hosted/server/src/contracts/app-accounts.ts:163`, `apps/hosted/server/src/contracts/groups.ts:110`, `apps/hosted/server/src/contracts/oauth-clients.ts:101`, `apps/hosted/server/src/contracts/schedules.ts:92,110–122`, `apps/hosted/server/src/contracts/webhooks.ts:79`, `apps/hosted/server/src/contracts/api.ts:81–91,200–213`, `apps/hosted/server/src/contracts/mcp-connections.ts:57–97`, `apps/hosted/server/src/contracts/organization-removal.ts:110–123`, `apps/hosted/server/src/contracts/user-removal.ts:59–76`, `apps/hosted/server/src/contracts/webhook-setup.ts:32–45`, `apps/hosted/server/src/contracts/tools.ts:154–188`, `apps/hosted/server/src/implementation/accounts.ts:151–172`, `apps/hosted/server/src/implementation/tools.ts:152–184`, `apps/hosted/server/src/implementation/bearer-access.ts:607–639`. Cloud and Self-host API groups: `apps/hosted/cloud/src/contracts/api.ts:10–19` and `apps/hosted/self-host/src/contracts/api.ts:6–11`. Error tags for deletion guards: `AppWebhooksActive`, `AppWorkflowsActive`, `AccountLinkedToApp`, `AccountWebhooksActive`, and `AccountWorkflowsActive`.
- `/docs/api-keys` (`apps/docs/content/api-keys.md`), `/docs/apps/source-and-git` (`apps/docs/content/apps/source-and-git.md`), and `/docs/run/cli/from-a-shell` (`apps/docs/content/run/cli/from-a-shell.md`)
  - CI deploys with a personal access token in `EXECUTOR_ACCESS_TOKEN`, host and organization selection, source validation, deploy flags and order: `packages/app-management/src/cli.ts:81–105,122–157,255–299,812–874`, `packages/app-management/src/implementation/hosts.ts:12–21`, `packages/app-management/src/implementation/node-auth.ts:20–39`, `packages/app-management/src/implementation/cli-source.ts:88–97`. Self-host bearer authentication: `apps/hosted/self-host/src/auth.ts:117–126`. Cloud PAT membership and role, app write permissions, and token creation: `apps/hosted/server/src/implementation/bearer-access.ts:495–524,607–627`, `apps/hosted/server/src/implementation/organization.ts:164–203`, `apps/hosted/server/src/app-management.ts:26–50,60–105`, `packages/app-management/src/http.ts:122–145,256–281`, `apps/hosted/web/src/implementation/components/auth.tsx:153`, `apps/hosted/web/src/implementation/components/dashboard-frame.tsx:107`, `apps/hosted/web/src/implementation/pages/tokens.tsx:295–425`.
- `/docs/connect-an-account` (`apps/docs/content/connect-an-account.mdx`) and `/docs/build/accounts` (`apps/docs/content/authoring/accounts.md`)
  - **Unlink**, **Delete unused account?**, **Keep account**, Local **Disconnect account**, and Hosted **Delete account**: `packages/ui/src/implementation/dashboard/app-accounts.tsx:79–108,147–173,194–230,799–826`, Local `apps/local/web/src/implementation/pages/app-accounts.tsx:97–119` and `apps/local/web/src/implementation/pages/account-actions.tsx:36–43`, Cloud `apps/hosted/web/src/implementation/pages/app-accounts.tsx:97–162,184–190` and `apps/hosted/web/src/implementation/pages/account-actions.tsx:35–42,155–169`. Linked-account selection and removal guards: `packages/sdk/src/implementation/linked-accounts.ts:27–63`, `packages/sdk/src/implementation/accounts.ts:250–283`, Local `apps/local/server/src/implementation/dashboard.ts:573–585`, Cloud `apps/hosted/server/src/implementation/accounts.ts:57–95,151–172`. Webhook source reconciliation: Local `apps/local/server/src/implementation/app-accounts.ts:270–345`, Cloud `apps/hosted/server/src/implementation/app-accounts.ts:217–295`, and `packages/sdk/src/implementation/webhook-sources.ts:525–547,565–622`.
  - Connect-form credential checks, button labels, failure messages, and identity rendering: `packages/apps/src/contracts/provider.ts:239–257,272–280`, `packages/sdk/src/implementation/account-health.ts:68–95,307–318`, `packages/ui/src/implementation/dashboard/account-form.tsx:88–145,174–214,342–356,378–447`, Local `apps/local/web/src/implementation/pages/app-accounts.tsx:155–167` and `apps/local/web/src/implementation/pages/account-form.tsx:56–85`, Cloud `apps/hosted/web/src/implementation/pages/app-accounts.tsx:270–278,318–329` and `apps/hosted/web/src/implementation/pages/connect-account.tsx:220–236`.
- `/docs/desktop/troubleshooting` (`apps/docs/content/desktop/troubleshooting.md`) and `/docs/run/cli/background-server` (`apps/docs/content/run/cli/background-server.md`)
  - Non-destructive `credential-denied` recovery (**Executor needs access to your keychain**, **Restart**, **Show logs**, **Quit**), credential-store unlock commands and key-file fallback, and the separate **Reset Executor data…** action: `apps/local/desktop/src/implementation/recovery.ts:65–72`, `apps/local/server/src/implementation/bootstrap.ts:53–87,297–346,410–420`, `apps/local/server/src/implementation/server-process.ts:327–377`, `apps/local/server/src/contracts/auth.ts:79,87`, `apps/local/desktop/src/main.ts:920`, `apps/local/desktop/src/implementation/reset.ts:188–203`.
- `/docs/mcp-clients` (`apps/docs/content/mcp-clients.mdx`) and `/docs/mcp/scoped-connections` (`apps/docs/content/mcp/scoped-connections.md`)
  - Multiple Cloud organizations via per-organization OAuth entries or a **Full account** PAT with a path or header selector: `apps/hosted/cloud/src/main.ts:484–490`, `apps/hosted/server/src/implementation/mcp-http.ts:174–185,417–447`, `apps/hosted/server/src/implementation/bearer-access.ts:108–135,325–352,449–456,495–555`, `packages/mcp-auth/src/contracts/grant-enforcement.ts:89–94`.
- `/docs/organizations/members` (`apps/docs/content/organizations/members.md`) and `/docs/organizations/settings` (`apps/docs/content/organizations/settings.md`)
  - Cloud ownership role options and member controls, owner-only organization deletion and Admin management, and user account deletion when an organization has one owner: `apps/hosted/server/src/implementation/organization-auth.ts:18–22,179–193`, `apps/hosted/web/src/implementation/components/organization-members.tsx:369–410,454–467`, `apps/hosted/server/src/implementation/access.ts:71–81`, `apps/hosted/server/src/implementation/organization-removal.ts:34–49`, `apps/hosted/server/src/implementation/user-removal.ts:34–39,87–98,121–126`.
