# Deploy, "needs setup", and finding out why

## From an agent, with Executor's MCP tools

This is the main way an app is built. Executor's MCP server gives an agent
`skills`, `search`, `describe`, `call` and `execute`; deploying is a call to
Executor's own management tool from an `execute` program. Find its exact
signature first (it differs between hosts):

```js
return await tools.search({ query: "Executor apps deploy" });
```

On a local Executor it is `tools.executor.apps.deploy`. Send every file of the
app, each as `{ path, content }` (`{ path, content, encoding: "base64" }` for a
binary one), with `index.ts` and `package.json` among them.

`execute` refuses a program over 65,536 characters, so an app of real size
cannot be deployed by inlining its files into a program. Use `call` instead,
with `tools.executor.apps.deploy` as the tool and the body below as its input.
A small app fits in a program:

```js
return await tools.executor.apps.deploy({
  body: {
    owner: "local",
    name: "My app",
    files: [
      { path: "index.ts", content: "<contents of index.ts>" },
      { path: "package.json", content: "<contents of package.json>" },
      { path: "migrations/0001_create_notes.sql", content: "<contents>" },
    ],
  },
});
```

The first call creates the app and deploys it; the result names it
(`app.id`, `app.slug`). To deploy a change on a local Executor, call it again
with `app: "<id>"` in place of `name`. On a hosted Executor that call only
creates apps: a new version of an existing app goes through
`tools.executor.appManagement.deploy`, with the app's id and the files. Then start a new `execute` to reach the app's tools, as
`tools["<slug>"].<tool>(input)`. On a hosted Executor, `owner` is the
organization: read it with `context.get({})`, and read the tool's signature
with `tools.search.describe({ paths: ["<path>"] })` before calling it.

In model mode, a call to a tool not marked read-only stops with
`approval-required`. The person approves it, and the agent calls `resume` to
get the call's result. If whoever approved already passed that result back to
the agent (a helper that approves and resumes in one step), there is nothing
left to resume. In other modes something else stops it, or nothing does (mcp.md,
"Tools that only read").

Executor's own tools (`tools.executor.*`: `apps.deploy`, `appRuns.rerun` and the
rest) act without asking, in every mode. Don't expect to be asked before a
rerun or a deploy.

A deploy ends the app's calls still open 5 seconds after it starts. On
Executor Cloud a plain HTTP client then sees such a response's body end early
with no error, so a stream that may outlast a deploy should send its own end
marker (SKILL.md, rule 8).

## What a deploy does

1. Bundles `index.ts` for Cloudflare Workers, and `ui/` with Vite if present
   (not yet on Executor Cloud: see [page.md](page.md)).
2. Starts the new version without its database, to read what it declares:
   its tools, scheduled jobs, workflows, public paths and settings.
3. Runs pending migrations, in one transaction.
4. Makes it the active version. Runs that were asleep carry on in it.

A step that fails leaves the previous version active and says which step,
file and line.

On a self-hosted Executor and on Cloud, a new app is visible only to whoever
deployed it. Set its audience (the app's access settings, or
`PATCH …/apps/<id>/access`) before others call it.

The deploy's answer gives the app's own `address`: its `url` and a `status`.
`pending` means the address is still being prepared (on Executor Cloud, a new
organization's certificate takes a few minutes); wait for `ready` before
handing the address to anyone, such as a webhook provider. The address can
start answering before its status says `ready`, so `ready` is the certain
moment, not the earliest. `failed` comes with a `reason` and a `message` that
says what to do. Read it again later from the app host's answer about the app.

## Removing an app

Removing an app takes it away at once: it is no longer listed, called or
served, and a call still running is cut off. Its files and data are cleaned up
shortly after; if the file store refuses at first, Executor keeps trying until
they are gone.

## From a terminal, with the released `executor` CLI

The released CLI finds a local Executor running on the machine by itself.
On a hosted one, app commands sign in on their own: run
`executor apps login --host <origin>` first. `executor login` signs in the
tools (`executor call`, `executor search`), not `executor apps`. Then:

```sh
executor apps create --name "My app" --files ./my-app
executor apps deploy --app <the id create printed> --files ./my-app
executor search --namespace my-app
# an app started from the template: its tool is remember
executor call 'tools["my-app"].remember' --input '{"text":"milk"}'
executor execute --code 'return await tools["my-app"].remember({ text: "milk" })'
```

`execute` takes its program in `--code`, not as an argument. `apps create` saves the source, but
`apps deploy` doesn't build what `create` saved: it needs `--files` (or
`--commit`) every time. Without one it answers `SourceRejected`: "Pass exactly
one of --commit and --files. Nothing was uploaded."

The CLI's output is JSON on stdout; progress lines (a page's build) go to
stderr.

An app's routes other than its MCP server answer only a signed-in browser,
like its page: `curl` gets `401` (`UiUnauthorized`) with or without an API
key, and a terminal can't reach them. **Never declare a path public only to
test it**: public is for what anyone may reach (identity.md). Instead, prove
the route through a tool that does the same work (the tool and the route
calling one function), or give the person the address to open.

## From a terminal, to a local Executor built from this branch

From the root of an `executor-next` checkout:

```sh
bun install --frozen-lockfile
bun run server
```

It keeps its data and keys inside the checkout (`.local/dev/`), so it does not
touch an Executor you already run. When it is up it logs `Local server ready`
with its address, `http://127.0.0.1:<port>`; the API key is `apiKey` in
`.local/dev/keys.json`. Use that loopback address, not the
`https://local.….executor.localhost` one it also prints: the CLI sends the
API key only to a local server.

In another terminal, from the same checkout:

```sh
export EXECUTOR_HOST=http://127.0.0.1:<port>
export EXECUTOR_API_KEY=$(node -p 'require("./.local/dev/keys.json").apiKey')
bun run executor -- apps create --name "My app" --files ./my-app
bun run executor -- apps deploy --app <the id create printed> --files ./my-app
bun run executor -- search --namespace my-app
bun run executor -- call 'tools["my-app"].remember' --input '{"text":"milk"}'
```

`create` saves the source; `deploy` builds it and makes it active (run it again
after each change); `search` lists the app's tools under its slug, and `call`
runs one. `./my-app` can start from this skill's `samples/` (SKILL.md, "Layout").

Executor's own management tools (`tools.executor.apps.*`,
`tools.executor.appManagement.*`) take their input in the API's shape: the
app's id in `path`, a request's fields in `body`. For example
`{ "path": { "app": "app_…" } }` for `tools.executor.apps.get`, and `body`
for the deploy above. Read a tool's signature with
`tools.search.describe({ paths: [...] })` first.

To see a deploy took, read `hostDeployment`: for a new-format app it names the
deployment that is active, in the deploy's answer and wherever the app is
shown (`executor apps list`, `tools.executor.apps.get`). `activeVersion` is
today's format's field and is `null` for a new-format app, so `activeVersion:
null` doesn't mean the deploy failed.

The deploy's answer names the accounts and the settings the version needs
(each setting with whether it's a secret and whether it's set), and the paths
it made public, but it doesn't list the app's tools, jobs or workflows. See the
tools with `executor search --namespace <slug>` (or `tools.search`), and runs
with `tools.executor.appRuns.list`.

## Needs setup

An app whose settings are missing or invalid does not fail the deploy: it is
installed, and shows "needs setup" with the setting's name until someone
fills it in. Requests to it get `503` with an `x-executor-start-failure`
header naming why (`missing-setting`, `invalid-setting`, `start-failed`).

It's the same answer whenever the app reads a setting that has no value yet,
whether as it starts or inside a tool or a route. The call gets the `503`,
naming the setting and the app's settings page, and its record (a job's run
record, for a job) says
"The setting X has no value yet. A person sets it on the app's settings page:
<address>". Give that address to the person (accounts.md, "What only a person
can do"). To a caller who isn't a member (a public path, a webhook's sender),
the answer says only that the app isn't set up. A missing setting your own
code catches and handles stays yours: the answer is what your code returns.

## Finding out why something failed

- A tool's declared failure reaches the agent (its fields only if it is not an
  `Error`: mcp.md). Anything else
  is an internal error.
- `Effect.log` and `Effect.withSpan` in the app are its telemetry: Executor
  records them with the call that made them, and with each background run.

To find a failure's cause, go to its trace through Executor's records tools
(read each one's signature with `tools.search.describe` first):

1. For a call (a tool, a page's request), `tools.executor.appRecords.calls`
   lists the app's calls, newest first, each with who called, how it ended and
   its trace. Look for the outcome `failed`. An answer's `Reference: …` is not
   a trace: pass it to `appRecords.calls` as `reference`, with `kind=tool` for
   the call alone, and the row it finds carries the trace.
2. For background work (a job, a workflow, the run a hook started), go to
   `tools.executor.appRuns.list` with `status` `failed` or `retrying`, then
   `appRuns.get`: the run has the error, each step's attempts and when it
   next wakes (`wakeAt`), and each step names its own `trace` for step 3 (the
   run's own trace is its latest generation's). Its wakes show among the calls
   as `ok`, since Executor delivered each one.
3. `tools.executor.appRecords.trace` with that trace gives the spans and logs,
   and the error's cause: a `SqlError`'s SQLite message (`UNIQUE constraint
failed: books.slug`) is there, not in the error the caller saw.
4. `tools.executor.appRecords.database` runs a read-only query on the app's
   database, to see the rows the call met.

What the records don't hold:

- **A credential Executor handed the app:** a linked account's token and
  fields, and a secret setting's value, read `<redacted>` wherever the app's
  code put them into a record: an error's message, tag or name, a log line, a
  span's name or attributes, or a run's payload. Only the exact value is
  replaced. A value under 4 characters is not redacted at all, since replacing
  it would rewrite ordinary words in every record. An encoded, split or partly
  printed copy is not replaced either, nor a key the app got any other way. A tool's declared failure is redacted in its call row
  only when the tool answers as one JSON body of 1 MiB or less that has
  arrived by the first-response deadline. A streamed (SSE) answer's failure,
  or a larger or later one, is kept only as a note that it wasn't checked,
  not its text. The app's own database, which
  `appRecords.database` reads, holds whatever the app wrote, unredacted. A
  rerun gets the payload as it was given, not the record's copy.
- **A tool's input:** if you'll need it to reproduce a failure, log what
  matters with `Effect.log` (never a secret).
- **A durable sleep as a step:** a sleeping run shows as the run's state,
  `sleeping`, with its wake time (`wakeAt`); its wake shows as another
  execution.
