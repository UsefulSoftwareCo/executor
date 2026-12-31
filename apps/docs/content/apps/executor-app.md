---
title: The built-in Executor app
description: "Understand the built-in Executor app that ships in every workspace, including its management tools, skills, managed API key eligibility, and feedback.submit tool."
---

Every Executor workspace comes with a built-in app whose slug is `executor`. It wraps Executor's own management OpenAPI surface as MCP tools (apps, accounts, workflows, schedules, webhooks, skills, and `feedback.submit`), loads Executor's built-in skills (`executor`, `code-mode`, `app-authoring`) from `/.well-known/agent-skills/index.json`, and lets connected agents inspect and manage Executor itself. It ships on **Local**, **Self-host**, and **Cloud**.

**The step that matters most:** start any agent session by reading its entry skill with `skills({ app: "executor", name: "executor" })` (or `executor skills --app executor --name executor`), and discover management tool paths with `search({ namespace: "executor" })`.

**Prerequisites:** a running Local, Self-host, or Cloud workspace with an MCP client or the `executor` CLI. To read the entry skill or use the management tools, connect with access to the **Executor** app. On Cloud or Self-host, also link the app's required **Executor** account. Eligible owners and admins receive an automatic key as described below (on **Cloud**, a verified email is also required).

**You'll know it worked when…** `search({ namespace: "executor" })` returns management tools under `tools.executor.*` and `skills({ app: "executor" })` lists `executor`, `code-mode`, and `app-authoring`.

## How to use it

The app exposes management tools and skills on all targets, while authentication and available management operations differ between hosted targets and Local:

### Cloud and Self-host

- **Managed API key:** on Cloud and Self-host, Executor automatically creates and links a managed API key named `Executor app (created automatically)` for eligible organization owners and admins (on Cloud, verified email is also required; Self-host does not require email verification). The key is scoped to that user and organization and checked against their role. With that account linked on the default **Executor** app, Executor injects the organization header and path parameter default automatically so callers do not need to pass the organization ID manually.
- **Automatic key renewal.** After an HTTP `401`, Executor can replace an eligible managed key if the old key record is gone and the account still matches the managed link. If a failed call reports that access was restored, check for earlier effects before deciding whether to retry.
- **If someone changes the app.** Managed keys belong to the version of the app that Executor supplies. When someone activates another version, their own link stays, everyone else's managed key and its link are removed, and no managed keys are created while that version runs. Each person can then link an account on the app's **Accounts** tab if they want the changed version to use it. Accounts people linked themselves stay linked, a managed account that is also linked to another app keeps its key, and updates Executor makes to the app change nothing. A self-hosted server whose app was changed before this rule existed applies it once, when an update to it first starts. Such a server does not know who made the change, so every owner and admin links an account again, unless only one person ever had access.
- **Tools available:** covers `apps`, `appAccounts`, `accounts`, `skills`, `tools`, `schedules`, `webhooks`, `workflows`, `appData`, `organization`, `groups`, `oauthClients`, `mcpConnections`, `toolCalls`, `context.get` (returns your current `organization`, `slug`, `role`, and `gitOrigins`), and `feedback.submit`.

### Local

- **Local API key link.** Local Executor links the built-in app to its Local API key automatically.
- **Tools available:** covers `apps`, `appAccounts`, `accounts`, `accountConnections`, `skills`, `tools`, `schedules`, `webhooks`, `appWorkflows`, `appWorkflowRuns`, `webhookLinks`, `appManagement` (`create`, `deploy`, `source`, `history`, `git`, `commit`, `copy`, `catalog`), `framework.release`, and `feedback.submit`. To install from the official catalog on Local, use **Add app** -> **Browse app catalog**. For an app published in the public registry, use `executor apps install` with the published package name and commit.

### Sending feedback with `feedback.submit`

`feedback.submit` sends your feedback to Executor’s product analytics endpoint and reports acceptance when the endpoint returns success. On Cloud, the event includes your user and organization IDs. Keep credentials, personal data, and private business data out of the message.

## What it can change, and approvals

The built-in Executor app’s management tools run without their own Executor approval prompt. When the connection allows the tool and the linked Executor credential permits the action, an agent can deploy app code, delete apps or saved accounts, unlink accounts, remove webhooks, change schedules, and terminate workflow runs.

Use a [scoped connection](/docs/mcp/scoped-connections) to omit the **Executor** app, choose **Read-only tools**, or select **Specific tools**. On Cloud and Self-host, leave `tools.call` out if the connection needs to limit which other apps or tools the agent can invoke. `tools.call` uses the linked Executor credential’s permissions for the target call and returns an error if the target tool requires approval.

## Example

On Local, use a CLI profile with no configured or remembered host. On Cloud, run `executor login`. On Self-host, run `executor login --host https://executor.example.com` with your server's origin. On Cloud or Self-host, make sure the **Executor** app's required account is linked first (see the prerequisites above). Then discover the built-in skills and management tools from your terminal:

```bash
executor skills --app executor --name executor
executor search --namespace executor
```

Inside MCP `execute` on **Cloud** or **Self-host** (using a connection that includes the **Executor** app as an eligible owner or admin, with verified email on Cloud; note that a Self-host catalog may be disabled with `EXECUTOR_CATALOG_URL=off`):

```js
const context = await tools.executor.context.get({});
const matches = await tools.executor.organization.catalog({
  query: { search: "gmail", limit: "20" },
});
return { organization: context.slug, role: context.role, matches };
```

To install a match from `organization.catalog`, pass its entry `id` and desired app name to `tools.executor.apps.install({ body: { entry: "<entry-id>", name: "<app-name>" } })`, then connect any required account with `appAccounts.userConnect` or `appAccounts.appConnect`.

## Limits

- **Browser actions.** Use the dashboard to answer browser approvals, including approvals for Local scheduled runs, and to create, edit, or revoke scoped MCP connections. Complete browser-based webhook setup in the browser. On Cloud, use the dashboard to start organization or user account deletion.
- **Local protection.** The management API blocks deleting or renaming the built-in Executor app and editing or deleting its managed account.
- **Deletion.** Stop the app’s webhooks and finish or terminate its queued or running workflows before deleting an app. Unlink a saved account from **App accounts** before deleting it. Webhooks that depend on the account and workflow runs that have it pinned can also block deletion.
- **Account reads.** Account lists, details, and connection status omit saved credential fields and OAuth tokens.
- **Managed key eligibility:** automatic provisioning and renewal of the managed API key apply only to organization owners and admins (with verified email required on Cloud).
- **Manual API keys are not auto-renewed:** if you linked a personal access token yourself, create its replacement on the **Tokens** page, then open the **Executor** app's **Accounts** tab and connect the replacement token for your organization.
- **Feedback requires analytics.** On Local or Self-host, you can turn analytics off by setting `DO_NOT_TRACK=1` or `EXECUTOR_DISABLE_ANALYTICS=1` before startup.

## Related

- [Scoped connections](/docs/mcp/scoped-connections)
- [Approvals](/docs/approvals)
- [Skills](/docs/skills)
- [Add an app](/docs/apps/add)
- [Personal access tokens](/docs/api-keys)
- [Usage analytics](/docs/run/usage-analytics)
- [The MCP endpoint](/docs/mcp)

To use the CLI with Cloud, sign in with `executor login`. For Self-host, add `--host <your origin>`. Local needs no sign-in.
