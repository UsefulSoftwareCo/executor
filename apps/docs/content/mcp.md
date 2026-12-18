---
title: The MCP endpoint
description: "Connect a compatible MCP client over streamable HTTP or stdio and discover and call the app tools your connection authorizes."
---

Executor stores credentials for your connected accounts and exposes one streamable HTTP MCP endpoint at `/mcp` so an agent can use authorized app tools through a single server. Connect your client to `https://mcp.executor.sh/mcp` (**Cloud**), `<your origin>/mcp` (**Self-host**), or `http://127.0.0.1:4312/mcp` (**Local**, default port), or run `executor mcp` over stdio.

- **Available on:** Local, Self-host, and Cloud.
- **Prerequisites:** At least one app in Executor with its required accounts linked (see [Connect an account](/docs/connect-an-account)) and an MCP client that supports streamable HTTP or stdio commands. For the stdio bridge, install the Executor 2 CLI first (`npm i -g executor@2.0.0-beta.79`). With no host selected or remembered, `executor mcp` starts or uses Local; for Cloud, sign in with `executor login` first; for Self-host, sign in with `executor login --host "$EXECUTOR_ORIGIN"`.
- **Main command (stdio bridge):**
- Hosted: no fork-hosted endpoint is published. Use the origin supplied by your own operator.
- Self-host: `<your origin>/mcp`
- Local: `http://127.0.0.1:4312/mcp`

```bash
claude mcp add executor -- executor mcp
```

You'll know it worked when your client lists Executor's tools (`skills`, `search`, `describe`, `call`, `execute`, and `resume` outside `native` mode) and `search` returns tools from your apps.

## Endpoint URLs by target

| Target | Streamable HTTP URL | Auth method |
| --- | --- | --- |
| **Cloud** | `https://mcp.executor.sh/mcp` | Browser OAuth or personal access token (see below) |
| **Self-host** | `<your origin>/mcp` | Browser OAuth or personal access token (see below) |
| **Local** | `http://127.0.0.1:4312/mcp` (default port) | Local browser OAuth (requires a running service and paired dashboard), or local server API key (`Authorization: Bearer <key>`) |

On Cloud, use `https://mcp.executor.sh/mcp`—the dashboard origin `app.executor.sh` does not serve `/mcp`. On Local, use the server's reported port if you changed it, and make sure the MCP client can reach the loopback listener.

For a personal access token (PAT) on Cloud or Self-host, use the organization-specific MCP URL from **Connections** (`/org/<slug>/mcp`). If the token is pinned to one organization, you can also use the plain `/mcp` URL. A full-account PAT using plain `/mcp` requires the `X-Executor-Organization` header to select the organization.

Migrated Cloud organizations can keep using [Executor v1 MCP URLs](/docs/run/cli/upgrade#executor-v1-mcp-urls-cloud). When moving a client from Executor v1, reconnect it through OAuth using the legacy URL.

## The tools

The endpoint keeps a fixed `tools/list` surface no matter how many apps you add (the server also registers event and skill extensions). The MCP instructions direct clients to the built-in Executor app's `executor` skill. Reading it requires access to the app and any required linked account. The skill points to `code-mode` and `app-authoring`.

- **`skills`**: `skills({})` lists available app skills and `skills({ app, name })` reads one. The skill reader returns UTF-8 files as text and does not execute the returned file, though listing or reading can evaluate the app's code and run its dynamic skill loader with linked accounts. Some app skills require a linked account. Skill text and `allowed-tools` metadata grant no permissions.
- **`search`**: Finds app tools by words in their paths, descriptions, and labels, returning each tool's exact path and input type.
- **`describe`**: Returns the full description and input/output signatures for up to 20 exact tool paths from `search`.
- **`call`**: Calls one `{ path, input }` or an array of independent tool calls concurrently under the `calls` key.
- **`execute`**: Runs a JavaScript program inside Executor's interpreter over your apps to chain calls or filter large responses before they enter model context.
- **`resume`**: Continues a `call` or `execute` request that paused for approval or user input. Not exposed in `native` mode, where the client answers in place.

## Direct calls

Pass `{ calls: { path, input } }` for one direct call or `{ calls: [{ path, input }, ...] }` for concurrent calls:

```json
{ "calls": { "path": "tools.executor.appManagement.list", "input": {} } }
```

A completed response puts the outcome in `execution.value`. If you pass an array, the outcomes keep the same order. Each outcome has `ok` and either `value` or `error`; one failed call does not stop the others. Paused requests return an interaction instead. See [Code mode and tool execution](/docs/mcp/code-mode) for full `call`, `search`, `describe`, and `execute` semantics.

## Codemode

Use `execute` when one tool's output feeds the next call or when a large payload should be reduced before returning to the model. Inside `execute`, tools are async functions on `tools.<app-slug>.<tool-name>` (or bracket syntax such as `tools["app-with-hyphens"].router.tool`), alongside `tools.search` and `tools.search.describe`. Read the full reference, interpreter limits, and media/file handling in [Code mode and tool execution](/docs/mcp/code-mode).

## Signing in from the browser

### Cloud and Self-host

1. Add the `/mcp` URL to your MCP client (see [Add an MCP client](/docs/mcp-clients)).
2. Your client registers via OAuth and opens `/mcp/authorize` in your browser.
3. Sign in to Executor, choose an **Organization**, choose **Access** (**All apps**, a saved scoped connection, or **New connection**), and choose **Approvals** (**Automatic**, **Through your agent**, **In your browser**, or **In your client**).
4. Approve the connection. The client receives an OAuth token bound to that organization, access scope (for a scoped grant, the connection ID), and approval mode—the OAuth exchange does not issue your password or service credentials. Note that app tools can still return values their code can read.

Hosted MCP requests check the OAuth token, grant, and current membership. A revoked grant can return HTTP `401`. An otherwise valid grant without the required organization membership can return HTTP `403`. Switching organizations in the dashboard never retargets an existing MCP grant—connect again to authorize a second organization.

An [archived organization](/docs/organizations/settings#archive-or-unarchive-an-organization) refuses new and existing grants alike with a message that names the organization and asks an owner to unarchive it. Unarchiving restores access.

You'll know it worked when `GET /mcp/whoami` with the bearer token returns your organization, scope, and approval mode, or when your agent runs `search` and receives matching tool paths.
## Files

An app tool that produces a file returns a small handle instead of its bytes.
When a `call`, `execute` or `resume` result holds a readable handle, it also carries a
`resource_link` block after its text, naming `executor-file://<organization>/<id>`
with the file's size, type and SHA-256. The text and structured content are
unchanged. Clients on MCP 2025-03-26 or older have no `resource_link` and get the
result as before.

Read the file with `resources/read` on that URI. The server returns the whole
file as `text` when its type is text, including JSON, YAML and TOML, and it is
valid UTF-8, and as a base64 `blob` otherwise, up to a limit of 4 MiB on Cloud and 8 MiB on self-host and
local. A larger file fails with a typed error whose `data` names `FileTooLarge`,
the size and limit, and a signed HTTPS link that downloads the exact bytes
without another credential; the message repeats the link and the
`executor files get <id>` command that fetches the file. Executor still imposes
no tool-result size cap; resource reads have their own limit.

How a file is read and previewed follows the content type it was stored with.
`executor files put <path>` takes it from the file's extension, such as
`application/yaml` for `config.yml`, unless you pass `--content-type`. Uploading
bytes the organization already holds returns the existing handle and keeps its
type; to change the type, delete the file on the Files page and upload it again.

`resources/list` is empty by design, and the server advertises one template,
`executor-file://{org}/{id}`. A file is reachable only by the organization that
owns it: another organization's, expired, deleted and made-up handles all read
as "Resource not found", and they get no link. A [scoped
connection](#scoped-connections) cannot read files yet; connections that reach
every app, such as a personal access token or the local server key, can.
Authorization is per organization, not per app, matching signed download links: a
connection that reaches every app reads any file of its organization by handle id,
including one an app it could not use produced, and handle ids are unguessable.
A missing or unreadable file answers with MCP's resource-not-found code (-32002);
a store that cannot answer is an internal error (-32603).

## Signing in from the browser

A hosted deployment, when configured by its operator, and self-host use OAuth. Your client registers itself, opens your browser
at `/mcp/authorize`, and you sign in there. You then choose an organization and
approve the connection. The client receives a token; it never receives your
password or your accounts.

### Local

1. Start Executor locally (via the desktop app or CLI) so it listens on `http://127.0.0.1:4312` (or your configured port) and pair the local dashboard in your browser if you plan to use browser OAuth.
2. Point your MCP client on the same machine at `http://127.0.0.1:4312/mcp` (or `http://127.0.0.1:4312/mcp?connection=<id>` for a scoped connection).
3. On the local browser consent page, pick the **Approvals** mode and approve the client. Alternatively, pass the local server API key as a `Bearer` token at `/mcp` (not at scoped `?connection=` URLs).

You'll know it worked when your client lists Executor's tools and `search` returns tools from your local server.

## Scoped connections

A **scoped connection** restricts an MCP client to the apps, linked user accounts, tool subsets (**All tools**, **Read-only tools**, or **Specific tools**), and app events allowed by that connection. Create and manage them on the **Connections** page and connect via `/mcp?connection=<id>` or the sign-in screen. See [Scoped connections](/docs/mcp/scoped-connections).
A **scoped connection** is a named MCP URL that reaches only what you turned on.
Create one under **Scoped connections** on the dashboard's Connect page (`/org/<slug>/connect`). For
each app, choose which of the accounts you linked to it the connection runs as,
or none for an app without accounts, and which tools it exposes: all tools, read-only tools, or the tools
you pick. All and read-only include tools the app adds later. Approval rules
still come from each app's code. A connection never lists the accounts linked to
an app for everyone: access to the app authorizes them.

Each connection has its own URL, `/mcp?connection=<id>`, which still works: a
client that signs in there finds the connection already chosen. You can also
choose the connection when signing in at the plain `/mcp` URL. Either way the
grant follows the connection: edits apply to connected agents at once, and
revoking the connection revokes every grant issued through it. Personal access
tokens and the local server key are not limited by a connection; they keep full
access at the plain URL and are refused at a connection's URL.

An agent can list your scoped connections with the Executor app, but creating,
editing and revoking them happens on the dashboard, so an agent never widens its
own access.

On hosted and self-host, **Connected agents** on the same page lists each
client you approved, with the apps it can reach, and revokes its grant.

## Elicitation modes

When a tool requires approval or asks for input, the grant's approval mode (`automatic`, `model`, `browser`, or `native`) controls how Executor handles it. For browser review, use `?elicitation_mode=browser` and confirm **In your browser** on the consent screen. Select **Through your agent** on the consent screen to use `model` (`?elicitation_mode=model` still initializes the selector to **Automatic**). Once granted, the OAuth grant keeps that selection. See [Approval and elicitation modes](/docs/mcp/approval-modes).

## From a shell

The `executor` CLI calls the same MCP tools from a terminal and prints JSON: `executor search`, `executor describe`, `executor call`, `executor execute`, `executor resume`, and `executor skills`.

- The CLI picks an explicit `--host` (or `EXECUTOR_HOST`), then the remembered host from a prior sign-in, then the Local service.
- On **Local**, with no host selected or remembered, run tool commands directly—the CLI starts the local server if needed.
- On **Cloud**, sign in with `executor login`. On **Self-host**, run `EXECUTOR_ORIGIN="https://executor.example.com"` and `executor login --host "$EXECUTOR_ORIGIN"` to authorize tool commands and `executor mcp` in your browser.

`executor mcp` runs a local stdio MCP server that forwards messages to the selected host and refreshes its session automatically. Its instructions also tell the agent that the `executor` CLI is available in the shell so large results can be written to disk with `executor execute --file list-app-tools.js > result.json`.

## Example

Verify your local endpoint from a shell using `executor@2.0.0-beta.79` with no hosted target selected or remembered:

```bash
executor search "apps"
```

Inspect a specific tool returned by `search`:

```bash
executor describe tools.executor.appManagement.list
```

You'll know it worked when `search` returns a JSON page of matching tools (with `items` and `next`) and `describe` prints the full description and input/output schema for `tools.executor.appManagement.list`.

## Limits

- **Five vs. six tools:** `resume` is omitted in `native` mode (5 tools total); `automatic`, `model`, and `browser` modes expose all 6 tools.
- **One organization per grant:** A hosted OAuth grant stays bound to the organization selected at sign-in, even after token refresh.
- **Query string does not override a grant:** Changing `?connection=` or `?elicitation_mode=` after OAuth sign-in never widens access or weakens approvals.
- **Personal access tokens and local API key:** Neither can be used at `/mcp?connection=<id>`; Executor refuses them rather than falling back to unscoped access. Use OAuth for scoped connections.

### What is coming later

- **Remembering prior approvals:** Executor does not yet remember past approvals across separate calls.
- **Resuming after a server restart:** A paused `execute` program cannot continue after its server restarts. Check what its earlier calls did before deciding whether to run it again.

## Related

- [Code mode and tool execution](/docs/mcp/code-mode)
- [Approval and elicitation modes](/docs/mcp/approval-modes)
- [Scoped connections](/docs/mcp/scoped-connections)
- [MCP events](/docs/mcp/events)
- [Add an MCP client](/docs/mcp-clients)
- [Personal access tokens](/docs/api-keys)
- [Tools and approvals](/docs/concepts/tools-and-approvals)
