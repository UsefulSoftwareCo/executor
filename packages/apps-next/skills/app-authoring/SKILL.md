---
name: app-authoring
description: "Write, test, deploy and debug an Executor app in the new format (apps 2): an ordinary Effect 4 program that exports its Layer as `app`. Read before writing or changing one."
---

# Write an Executor app

An app is an Effect program. It exports its `Layer` as `app`
(`export const app = Layer.mergeAll(...)`), and Executor runs
it: it gives the app a SQLite database, a file system, settings, linked
accounts, a clock and the caller's identity, and it lets the app go when it is
idle. Everything you write is Effect's own API under its own name; only
`Session`, `Accounts`, `Access`, `Ask`, `Changes`, `App`, `Settings`,
`Provider`, `Http`, `Mcp`, `McpServer` and `RemoteMcp` come from `apps`.

**The code is Effect 4 (`effect` 4.1.6).** If you learned Effect 3, read
[effect4.md](effect4.md) first: most first deploys fail to compile on the
differences listed there.

## If new-format apps are switched off

New-format apps are on by default. On a local or self-hosted Executor, an
operator can switch them off. A new-format deploy is then refused with
"New-format apps are switched off on this Executor. An administrator turns them
on with EXECUTOR_APPS_PLATFORM=true." A today's-format app still deploys and
runs as before. Turning them on again is the person's (or their operator's),
not the app's:

- **Local:** `executor service set env EXECUTOR_APPS_PLATFORM true` (the
  desktop app uses the same setting). For a foreground `executor serve`, set
  the variable in its environment.
- **Self-host:** start the container with `-e EXECUTOR_APPS_PLATFORM=true`, or
  set it in the Bun entry's environment.

Only `false` turns them off, and a change takes effect at the Executor's next
start. Apps made while they were on stay listed if they're turned off again, with
no deployed version: they stop running and refuse a redeploy with the same
sentence. Once new-format apps are on again, those apps come back with their
data.

Local apps can run commands as the user running Executor. Install only trusted
apps. For stdio MCP servers see [mcp.md](mcp.md).

## Layout

```
my-app/
  package.json        dependencies: apps ("2.0.0-next.4"), effect ("4.1.6"), any other npm package
  index.ts            exports the app's Layer: export const app = ...
  migrations/         0001_name.sql or 0001_name.ts, run in order at deploy
  skills/<name>/SKILL.md   optional skills the app's MCP server serves
  ui/                 optional page (Vite), see page.md
  preview.ts          optional demo of the page for the app's listing, see page.md
```

**Start from [starter.md](starter.md)**, a complete checked app: a table, three
tools and a page, with its `package.json` and `tsconfig.json`. Change it rather
than writing the setup yourself.

Write `apps` as exactly `"2.0.0-next.4"` and `effect` as `"4.1.6"`. Executor's
`framework.release` and `executor apps framework` name the version for today's
format (`defineApp`), and an app of this format doesn't build with it. With a
shell, install exactly these:
`npm install --save-exact apps@2.0.0-next.4 effect@4.1.6`. Never `apps@latest`,
an unrelated earlier package, nor `beta`, today's format.

`framework.search` and `framework.describe` answer for today's format too,
unless the query names this version: `{ query: { text: "McpServer", version:
"2.0.0-next.4" } }`. They cover what comes from `apps`, not Effect's own API.

The deploy installs and bundles the app and answers a build's errors, but it
doesn't typecheck: a type error can deploy and misbehave. For example, an
imported name clashing with a local one silently used the local one.

- **With a shell,** run `tsc --noEmit` before each deploy, with the
  `tsconfig.json` from starter.md: without its `strict` and `skipLibCheck`,
  `apps`, published as its TypeScript source, doesn't typecheck.
- **Without one,** the deploy and the app itself are the check: stay close to
  the code in these files, and call every tool once after the deploy, with an
  input that should fail as well.
- **Either way,** read each tool's signature after a deploy
  (`tools.search.describe`) to see it's the one you wrote.

An app may depend on other npm packages: list each in `package.json`
`dependencies` with a registry version range (`"^1.2.0"`) or a tag. The deploy
installs and bundles them. They must run on Cloudflare Workers with
`nodejs_compat`, so no native modules. Addresses, git, `file:` and `link:`
specifiers and `npm:` aliases are refused, and so is a `node_modules` folder
among the source files.

## What the app is given

Executor provides these to the app's Layer; use them by their Effect names:

| Service              | From                 | What it is                                   |
| -------------------- | -------------------- | -------------------------------------------- |
| `SqlClient`          | `effect/sql`         | the app's own SQLite database (data.md)      |
| `FileSystem`, `Path` | `effect`             | the app's own files (data.md)                |
| `KeyValueStore`      | `effect/persistence` | a key-value store in the database            |
| `HttpClient`         | `effect/http`        | `fetch` to the internet (see below)          |
| `HttpRouter`         | `effect/http`        | the app's address: routes and `/mcp`         |
| `WorkflowEngine`     | `effect/workflow`    | durable workflows (background.md)            |
| `Config`             | `effect`             | the app's settings and secrets (accounts.md) |

On Executor Cloud an app's code, bundled with its dependencies, must stay under
64 MiB; larger is refused at deploy.

`fetch` reaches `http` and `https` addresses only. A self-hosted Executor and
Executor Cloud never let an app reach a private address (`127.0.0.1`, `10.x`,
…). On Cloud there are no TCP sockets either: `connect()` fails.

A layer that needs one gets it. A tool handler does not: it requires nothing
it does not declare, so list what it uses in `Tool.make(…, { dependencies:
[HttpClient.HttpClient] })`. A linked account's `.mine`, `.of` and `.all` need
`HttpClient`; accounts.md shows a tool that uses one. An HTTP route
(`HttpRouter.add`) declares nothing: it runs with the app's Layer, as a layer
does.

## Rules that are easy to get wrong

1. **The MCP server is request-scoped**: `McpServer.layerHttpRequestScoped`
   at `/mcp`, protocol `McpProtocol.v2026_07_28`. Nothing stays in memory
   between requests. See [mcp.md](mcp.md).
2. **A tool handler requires nothing it does not declare**: list services it
   uses in `Tool.make(…, { dependencies: [...] })`; declare the failures an
   agent should see with `failure`.
3. **Nothing in memory survives a request.** Executor starts the app afresh
   for every request and every background run, and stops it when that ends. A
   forked fiber, a timer, a cache in a variable: all gone. Keep state in SQL,
   the key-value store or files.
4. **Workflows replay.** The body runs again from the top on every wake. Put
   anything with a side effect, and any read of the clock or randomness, in an
   `Activity`. See [background.md](background.md).
5. **Scheduled jobs** are Effect's `ClusterCron`. A job whose body fails is
   delivered again until its slot is a day old: handle failure inside it, or
   start a workflow per unit of work. See [background.md](background.md).
6. **Who is calling** is `Session.current`; it fails with `NoSession` in
   background work. See [identity.md](identity.md).
7. **A response must begin within 60 seconds** of the request. Work that takes
   longer before its first byte answers at once and streams, or starts a
   workflow and lets the caller poll it. An app whose responses need longer
   to begin (a slow model behind it) declares its own limit,
   `Http.declare({ firstResponse: "5 minutes" })`, which the host holds to its
   ceiling of 10 minutes.
8. **A deploy ends open responses.** A deploy ends the app's calls still open
   5 seconds after it starts, so a long stream (a model's output, an export)
   is cut. Make it resumable (the client asks again from where it got to) or
   safe to repeat. On Executor Cloud the cut looks like a normal end to the
   client, with no error, while local and self-hosted Executors drop the
   connection: give a long response an end marker the client checks
   (`data: [DONE]`, a final line, a length), and treat a missing marker as a
   cut.

   The 60-second first response, the cut a deploy makes and large bodies are
   measured on local and self-hosted Executor; on Executor Cloud they are not
   measured yet.

9. **Do not compute for long in one call.** On Executor Cloud about 30 seconds
   of computing without yielding stops the call;
   on a self-hosted Executor nothing stops it and it holds every app. Work in
   steps of a few seconds: see "A long computation" in
   [background.md](background.md).
10. **A stopped call ends the app's request.** When an agent stops a call, or
    goes away while it runs, Executor ends the app's request: the handler is
    interrupted, and what it was fetching through `HttpClient` (an imported
    OpenAPI operation among them) is cancelled, even mid-answer. On Executor
    Cloud the app's request ends too, but an upstream answer that has already
    begun streaming may run on until it ends or reaches its own deadline. So
    give a long upstream request its own timeout rather than relying on a stop
    to end it.

**Seen working on Executor Cloud:** a `ClusterCron` job every minute with
nobody calling, workflows that sleep across deploys, public paths through
`Access.declare`, secret settings read as `Config`, link hooks, and an app's
files (with the differences in [data.md](data.md)).

## Topics

| Task                                                      | Read                           |
| --------------------------------------------------------- | ------------------------------ |
| A complete app to start from                              | [starter.md](starter.md)       |
| Effect 3 habits that break                                | [effect4.md](effect4.md)       |
| Tools, the MCP server, asking a question, skills          | [mcp.md](mcp.md)               |
| Who is calling, public paths                              | [identity.md](identity.md)     |
| SQL, migrations, files, key-value store                   | [data.md](data.md)             |
| Workflows, activities, sleeps, scheduled jobs, going idle | [background.md](background.md) |
| A page, refresh on change, desktop, a listing preview     | [page.md](page.md)             |
| Tests on your machine with `apps/testing`                 | [testing.md](testing.md)       |
| Deploy, "needs setup", finding out why something failed   | [deploy.md](deploy.md)         |
| Linked accounts, providers, settings and secrets          | [accounts.md](accounts.md)     |
| Webhooks from a linked account's service                  | [webhooks.md](webhooks.md)     |
