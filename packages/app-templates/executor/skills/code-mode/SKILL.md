---
name: code-mode
description: Call Executor app tools from execute. Search and signatures, slugs and accounts, unavailable apps, account connections, approvals and resume, limits and errors.
---

# Code mode

`execute` runs one JavaScript program over every app you can reach. App tools
are async functions under `tools`. One program can call several tools, combine
their results and return a small value, so large results never pass through
your context.

The interpreter has no imports, `fetch`, `process` or filesystem, no timers
(`setTimeout`, `setInterval`, `queueMicrotask`), and no `btoa`, `atob`,
`TextEncoder`, `TextDecoder` or `globalThis`. A tool
call is its only way out. Use `await`, and `Promise.allSettled` for independent
calls: one failed call then does not end the program, and the other results are
kept; each entry has `status` and `value` or `reason`. Use `Promise.all` only
when every call must succeed. As in JavaScript, code between two awaits runs
without interruption, so concurrent async functions can update shared variables. `console.log` output
comes back in `logs`. Write JavaScript; TypeScript syntax is not portable across
Executor hosts.

## Find tools and read signatures

```js
return await tools.search({ query: "send email", namespace: "gmail", limit: 5 });
```

`tools.search({ query?, namespace?, limit?, offset? })` returns one page of
ranked matches. Each item in `items` has the exact callable `path`, the first
line of its `description` and its `input` type on one line. A longer input type
is cut and marked `inputTruncated: true`. `namespaces` lists each app and titled
router on the page once, with the app's linked account labels, instead of
repeating them in every item.

`namespace` is an app slug, such as `gmail`, or a namespace inside it. Without
it, search loads and searches every app, which is slower. A page holds at most
`limit` items, 10 by default, and stops sooner at about 25 KB of JSON. `remaining` counts the matches after the page, and `next`
is the input for the following page, or `null` after the last match: call
`tools.search(next)` to continue.

Search leaves out output types and later description lines. For full detail,
pass up to 20 exact paths from search:

```js
return await tools.search.describe({ paths: ["<path from search>"] });
```

`describe` returns `items` with the whole `description` and the TypeScript
`signature`, with input and output types, plus their `namespaces`. A path that
names no tool comes back in `missing` with the closest `matches`.

Read a tool's input type before calling it; never guess argument names. Use
`describe` when the input was truncated or you need the result's shape. Each
tool takes one object. Tools generated from an API put route parameters under
`path`, query parameters under `query` and the request payload under `body`.

Prefer a narrow namespace and a small limit over broad searches, and return
only the fields you need. Call paths exactly as returned.

## Run a saved script

An app's skill can ship programs in its `scripts/` folder. To run one, read the
skill with `skills`, then call `execute` with `script` instead of `code`:

```json
{
  "script": {
    "app": "reports",
    "skill": "weekly",
    "file": "scripts/open-issues.js",
    "revision": "<revision from skills>"
  },
  "input": { "days": 7 }
}
```

The script is an `execute` program that reads its argument as `input`, or `{}`
when you pass none. It runs with your access, and its calls ask for approval as
they would from `code`. If the app's skills changed since you read them, the
call fails with nothing run: read the skill and the script again. To save a
program the user will want again, add it to a skill in an app they can edit,
say in `SKILL.md` what it does and which `input` it takes, and check the input
at the top of the script. A script cannot start another script.

## Slugs and accounts

Every app has a slug, which is its namespace: `tools.<slug>.<tool>`. Calls run
with the accounts the user linked to the app: one for each plain requirement,
and every linked account for a `.many()` requirement. Search results list each
app and its linked accounts in `namespaces`. Calls never choose accounts; an
input with `$accounts` fails with `AccountChoiceUnsupported`. A plain
requirement with no linked account fails with `AccountRequired`. To use a
different account, the user links it in the app's Accounts tab, which replaces
the one before. The `skills` tool takes the same slug as `app`.

Each execution discovers apps when the program or a search first reaches
them. After deploying or reconfiguring an app, or connecting an account, start
a new `execute` to see the change.

## Unavailable apps

Every completed result lists `unavailableApps`: apps or routers that
could not expose tools in this execution, each with a `reason`. Other apps keep
working. Search leaves out an unavailable app's tools, `describe` reports their
paths in `missing`, and calling one fails with that reason. An app that needs
an account and has none linked for you is listed only once a search or
`describe` names it; a call into it fails with that reason.

- `AppAccountRequired`: the app needs an account and none is linked to it for
  you. Connect an account (below), then start a new execution.
- `AppDiscoveryTimedOut`: the app did not list its tools in time. Discovery
  waits about 10 seconds, then stops once listings make no progress for 5
  seconds. A listing that was still running continues in the background, so
  retry in a new `execute` after a few seconds. If the app keeps timing out,
  tell the user its server may be down or overloaded.
- Other reasons are JSON with `code`, `message` and often `recovery`. Follow
  `recovery.instructions`.

## Connect accounts

Never ask the user to paste secrets into chat, never put credentials in tool
arguments or source, and never search their files for tokens. The Executor app
(slug `executor`) issues a secure browser link instead:

- Local: `appAccounts.userConnect` (or `appAccounts.appConnect` for the
  app's own requirement), naming the app and requirement in `path`, then
  `accountConnections.get` to check it.
- Hosted, Cloud and self-host alike: `appAccounts.userConnect` (or
  `appAccounts.appConnect` for the app's own requirement, if you can edit the
  app), naming the requirement in `path`, then `accounts.connection` to check
  it. Hosted
  management calls need the organization: call `context.get({})` first and pass
  its `organization` as `path.organization`. For an OAuth sign-in,
  `accounts.oauthSetup` lists the scopes it will request and the resource
  indicator it will send; tell the user.

Search for these tools and read their input types first; the connect tools
require `body`, so pass `body: {}` when it has nothing. Give the user the
returned `url`; hosted `accounts.connection` returns it again, with progress in
`state.status`. To replace an account's credentials, pass its ID as `account`
in the same request. After they finish, check the connection in a new
execution, then start another to call the app's tools. Never wait or poll
inside one program.

## Approvals and input

A tool can require the user's approval, and a running tool can ask for input.
The program then pauses, and `execute` returns `status: "approval-required"` or
`"input-required"` with a `requestId` and an `elicitation` describing the
question. How you answer depends on the connection's mode:

- Automatic mode: Executor approves tool calls itself, so `approval-required`
  never appears; your own permission prompt for `execute` and `call` is the
  check. A running tool's `input-required` question still comes back to you, and
  you answer it as in model mode.
- Model mode: show the request to the user and get their answer.
  Call `resume` with `{ requestId, response: { action: "accept", content } }`,
  or with `action: "decline"` or `"cancel"`. Put the user's form fields in
  `content`. Never approve on the user's behalf.
- Browser mode: the result includes `approvalUrl`. Show it to the user, who
  answers in their signed-in browser, then call `resume({ requestId })`.
- Native mode: the MCP client shows its own prompt, and `execute` continues by
  itself. There is no `resume` tool.

`resume` continues the same program and returns its next pause or its result.
Declining makes that call fail inside the program. Never run the program's
source again to continue it: earlier calls may already have taken effect.
`busy` means another `resume` is advancing the program; wait for it.

When a resume does not give the result you expected:

- `status: "unavailable"` has a `reason` and a `message`. `answered`: another
  `resume` already claimed the request; its call may still be running and its
  result goes only to that resume, so check that response and do not resume
  again. `expired`: nobody answered within 15 minutes. `ended`: the program was
  cancelled or timed out. `not-found`: the request belongs to another grant or
  scoped connection, was forgotten after a while, or was lost when the server
  restarted. In model mode, a new MCP session on the same grant can still
  answer its requests.
- An accepted call that then fails returns that call's own error, such as
  `ToolCallFailed`, the same as without approval; follow its `recovery`. Some,
  such as an account that no longer resolves, fail before the tool runs.
- `response.code` `ApprovalUnavailable` means Executor did not resume the saved
  call for this answer; its message says why. If another answer already claimed
  it, that call may have run or still be running. The app or its accounts
  changing is one reason; Executor's storage failing while it checked them is
  another, and does not mean anything changed.

Code can run before a tool asks for approval, so in every case read current
state before calling again, and do not blame the service unless its own error
says so.

## Limits

These are the defaults. The source limit is fixed; a host can change the others.

- Program source: 65,536 characters, including app source passed as data. With
  a shell, deploy large apps with the `executor apps` CLI instead.
- Output: none. The returned value and logs come back whole, however large, but
  they fill your context, so return only the fields, count or page you need.
  The runtime limits one value crossing between an app and Executor, such as a
  tool's result, to 32 MiB. On Cloud, a result of a few tens of megabytes can
  also pass the session's 128 MB memory. Failures Executor recognizes get an
  error naming the likely limit, never a cut value; a larger value can end with
  no answer before your client's timeout.
- Tool calls: 100 per execution.
- Time: 5 minutes per execution, including discovery. Time spent waiting for
  the user does not count. Execute returns when the program ends or pauses for
  approval or input. An MCP client may give up sooner, often after 60 seconds,
  and cancel the program. Split long work into several executions.

## Read results and errors

A completed result has `execution.ok`. On success, `execution.value` holds what
the program returned. On failure, `execution.error` has a `kind`, a `message`,
and for Executor errors a `response` with `code`, `status`, `message`,
`recovery` and `retryable`. `recovery.action` is for the user;
`recovery.instructions` are for you. `retryable` means an unchanged repeat may
help and is considered safe. It does not guarantee success. Correcting input,
configuration or access may allow a new attempt even when `retryable` is false.
Never rerun an entire `execute` program merely to retry one failed tool.
`toolCalls` lists every call in order with its `outcome`.

`Promise.all` rejects on the first failure. If the program does not catch it,
the program ends, and calls still running are `interrupted`; calls marked
`success` did run. To keep the results of the calls that succeed when one
fails, use `Promise.allSettled` or a `.catch` on each call.

- `ParseError`, `UnsupportedSyntax`: fix the program; `location` points at it.
- `UnknownTool`: the path is wrong, its app did not load, or the app was
  deployed after this execution loaded it. Check `unavailableApps` and
  `suggestions`, then search again in a new execution.
- `InvalidToolInput`, or a `response.code` of `InputInvalid`: the input does
  not match the signature; the message names the fields.
- `ToolFailure`: the tool or its service failed. Follow `recovery`.
- `ToolCallLimitExceeded`, `TimeoutExceeded`: split the work into smaller
  executions.

A remote MCP tool returns its whole result. `isError: true` there means the
tool says it failed: the call does not throw, and its outcome is `failure`.
Check `isError` before using such a result. Other fields, such as `ok`, mean
what the tool's description says.

An outcome of `success` means only that the call returned normally, with no
tool error reported to Executor. It does not show that the intended action
happened: check the returned value, such as `isError` or the app's own status
fields, before treating it as done. `failure` and `interrupted` calls may have
had effects. Effects are never rolled back. When Executor could not confirm a failed write's
outcome, its recovery says so: do not repeat it automatically.
Inside a program, a caught tool error's `message` is the same JSON as
`response`, so a program can handle expected failures itself.

`status: "capacity-exceeded"` means the server is running too many programs.
Wait briefly, then retry.

## See images, hear audio and read files

You can look at any image, listen to any audio and read any file a tool gives
you. Wherever the value `call` or `execute` returns holds one of these MCP
blocks, at any depth, with its bytes in standard or URL-safe base64, you receive
it as its own content block instead of base64 text:

- `{ type: "image", mimeType, data }` and `{ type: "audio", mimeType, data }`
  arrive as media. The JSON shows `{ type, mimeType, contentIndex }` in place.
- `{ type: "resource", resource: { uri, mimeType, blob } }` arrives as a file,
  such as a PDF, which your client opens or saves for you to read. The JSON
  shows `{ type, resource: { uri, mimeType }, contentIndex }` in place.

The same block repeated is sent once. Screenshots from MCP servers already
arrive as images, and some tools return files as resources, such as email
attachments. Inside the program the block is whole, so its bytes can be passed
to another tool.

When a tool returns bytes some other way, such as `{ base64 }`, return them in
one of these shapes from `execute`: an image block for an image, and otherwise
a resource whose `uri` ends in the file's name:

```js
const file = await tools.example.download({ id });
return {
  type: "resource",
  resource: { uri: "file:///report.pdf", mimeType: "application/pdf", blob: file.base64 },
};
```

Never return, read, decode or describe base64 as text; return it as a block and
look. The `executor` CLI writes each block to a file and prints its `path`
beside its `contentIndex`.

Send feedback with the Executor app's `feedback.submit` tool when Executor gets
in your way or something works especially well; the `executor` skill says how.
