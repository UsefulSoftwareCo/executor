# Testing an app

`apps/testing` runs the app's Layer on your machine on SQLite, with a test
clock, the caller you name, and the settings you give. Add the test
dependencies:

```sh
bun add -d @effect/vitest@4.1.6 vitest@5.0.1 @effect/sql-sqlite-node@4.1.6
```

`apps/testing` comes with `apps` itself, installed as SKILL.md says
(`npm install --save-exact apps@2.0.0-next.4 effect@4.1.6`).

<!-- sample: samples/testing.ts#testing -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./server.ts";

it.effect("a member adds an item and sees only their own", () =>
  Effect.gen(function* () {
    const items = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
      settings: { TIME_ZONE: "UTC" },
    });
    const added = yield* items.callTool("add_item", { title: "milk" }, { as: "u1" });
    expect(added.structured).toMatchObject({ title: "milk" });
    expect((yield* items.callTool("list_items", {}, { as: "u2" })).structured).toEqual([]);
    // Move the clock: scheduled jobs and sleeping workflows that came due run now.
    yield* items.advance("1 day");
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

- `as` is the caller's user id. Leave it out and the request is nobody's: as on
  Executor, it reaches only the paths the app declares public
  (`Access.declare`), and anything else answers 401. So a test can show that a
  webhook is public and nothing else is.
- `tokens` stands in for linked accounts: `"<account>"` for the app's own,
  `"<account>:<userId>"` for a member's (see accounts.md). A value is the token,
  or `{ token, fields?, expiresAt?, scopes?, label? }`. A token the app reports
  as rejected answers `NeedsReconnection` on its next request.
- `advance(duration)` moves the clock and runs whatever came due: scheduled
  slots, sleeping workflows, retries. `settle` runs whatever is due now.
- `sql` is the app's database, for checks. Migrations run first, as at deploy.
- `database: "<file>"` keeps the database in a file. Passing the same file to a
  second `Testing.make` is a restart: the second copy starts from what the
  first left, so a test can show that a backfill resumes where it stopped.
- `source: new URL("..", import.meta.url)` serves the app's own text files to
  `apps/source`, chosen by the build's rule. Without `source`, `apps/source`
  serves no file.
- Files are kept in memory, whole. A test cannot show that a large file is
  streamed rather than held; only a deployed app can.
- Run with `bunx vitest run`.

## What `Testing.make` gives

| Member                                | What it is                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listTools(options?)`                 | The tools the app's MCP server lists to `as`, every page, each with `name`, `description`, `inputSchema`, `outputSchema`, `annotations` and `meta` (its `_meta`).                                                                                                                        |
| `listSkills(options?)`                | The skills the app's MCP server serves to `as`, every page, each with `uri`, `frontmatter` and `files` (each file's `uri`, `size` and `digest`).                                                                                                                                         |
| `readSkill(uri, options?)`            | One file of a served skill by its `skill://` URI, as `as`: its `mimeType`, with `text` for a text file and `bytes` for any other.                                                                                                                                                        |
| `callTool(name, args, options?)`      | One tool call over the app's MCP server, as an agent makes it. `answers` and `requestState` answer a question the tool asked (mcp.md).                                                                                                                                                   |
| `approval(name, args, options?)`      | What Executor would be told before calling that tool for `as`: `"ask"`, `"allow"` or `null`, from the approval function of the part serving it. Nothing is called.                                                                                                                       |
| `fetch(input, options?)`              | An HTTP request to the app, as `as`, with `init` for the method, headers and body.                                                                                                                                                                                                       |
| `advance(duration)`                   | Moves the clock and runs whatever came due.                                                                                                                                                                                                                                              |
| `settle`                              | Runs whatever is due now, until the app is quiet.                                                                                                                                                                                                                                        |
| `sql`                                 | The app's database.                                                                                                                                                                                                                                                                      |
| `logs`                                | Every line the app logged, oldest first: `time`, `level`, `message`, `cause`.                                                                                                                                                                                                            |
| `events`                              | Every event the app emitted (`McpServer.event`), oldest first: `name`, `id`, `occurredAt`, `data`, `member` (the one the emit named, else `null`). A test takes none, so each stays; one rolled back with its transaction isn't there, and two emits of one event with one `id` are one. |
| `link`, `unlink`, `redeploy`, `leave` | Account hooks, below.                                                                                                                                                                                                                                                                    |

`listTools` and `callTool` write the MCP request's protocol metadata
themselves. A part that reads the tools it calls from the catalog a listing
kept (an OpenAPI document, a GraphQL endpoint) needs one `listTools` before its
first `callTool`, as on Executor, where an agent lists before it calls.

<!-- sample: samples/listing.test.ts#listing -->

```ts
it.effect("lists the tools as an agent sees them, then calls one", () =>
  Effect.gen(function* () {
    const greeter = yield* Testing.make(app);
    const tools = yield* greeter.listTools({ as: "u1" });
    expect(tools.map((tool) => tool.name)).toEqual(["greet"]);
    expect(tools[0]?.annotations).toMatchObject({ readOnlyHint: true });
    const call = yield* greeter.callTool("greet", { name: "Ada" }, { as: "u1" });
    expect(call.structured).toEqual({ greeting: "Hello, Ada" });
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

A call's answer:

- `structured` is the result's structured content. A toolkit tool's `success`
  is there, an array included.
- `text` is the result's first text block. A part's tool that answers anything
  but a JSON object (an OpenAPI operation answering an array, say) answers in
  `text`, as JSON, with `structured` undefined.
- `isError` is `true` for a tool's failure; `errors` holds what the app logged
  as an error while the call ran (below).
- `resultType`, `questions` and `requestState` are for a tool that asks a
  question.

A test asks no one: a write runs straight through, approval or not.
`approval(name, args, { as })` shows what Executor would be told before the
call, from the part's `approval` function, and calls nothing:

<!-- sample: samples/approval.test.ts#approval-test -->

```ts
it.effect("says what Executor is told before each call, and calls nothing", () =>
  Effect.gen(function* () {
    const pets = yield* Testing.make(app);
    yield* pets.listTools({ as: "u1" });
    expect(yield* pets.approval("pets.createPet", {}, { as: "u1" })).toBe("ask");
    expect(yield* pets.approval("pets.listPets", {}, { as: "u1" })).toBeNull();
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## Skills the app serves

`listSkills({ as })` lists the skills the app's MCP server serves to `as`, every page of them,
each with its `uri`, its `frontmatter` and its `files` (each file's `uri`, `size` and `digest`).
`readSkill(uri, { as })` reads one file of a skill by its `skill://` URI and answers its
`mimeType`, with `text` for a text file and `bytes` for any other. Skills from `McpServer.skill`,
`McpServer.skillCatalog`, `Skills.github` and `Skills.wellKnown` are read the same way.

## Why a tool failed

A tool that dies answers the agent only "internal server error". In a test,
the call's `errors` hold what the app logged as an error while it ran, each
with its cause in full, and `logs` everything the app logged. Errors are also
printed (`print: "errors"`, the default; `"all"` or `"none"`).

<!-- sample: samples/defect.test.ts#defect -->

```ts
it.effect("a tool that dies shows its defect and the app's logs", () =>
  Effect.gen(function* () {
    const parser = yield* Testing.make(app, { print: "none" });
    const call = yield* parser.callTool("parse", { text: "abc" }, { as: "u1" });
    // The agent sees only "internal server error"; the test sees why.
    expect(call.isError).toBe(true);
    expect(call.errors.join("\n")).toContain("cannot parse abc");
    expect((yield* parser.logs).map((line) => line.message)).toContain("about to parse abc");
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## Account hooks

`link("<account>:<userId>")` links the account as a person does: it runs the
provider's `check` first (through `http`), then the app's `onLink`, which gets
the external id the check found and the entry's `label`. `link` returns the
check's verdict. As on Executor, a check that answers `unauthorized` or
`forbidden` refuses the link with `Testing.AccountCheckRefused`, runs no hook
and leaves the account unlinked.

<!-- sample: samples/check.test.ts#check-test -->

```ts
it.effect("links an account its check accepts, and refuses one it calls unauthorized", () =>
  Effect.gen(function* () {
    const notes = yield* Testing.make(app, {
      http: notesApi,
      tokens: { "notes:u1": "good-key", "notes:u2": "bad-key" },
    });
    expect(yield* notes.link("notes:u1")).toMatchObject({ status: "ok" });
    const refused = yield* Effect.exit(notes.link("notes:u2"));
    expect(refused).toEqual(
      Exit.fail(
        new Testing.AccountCheckRefused({
          account: "notes:u2",
          kind: "unauthorized",
          message: "The service answered 401.",
        }),
      ),
    );
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

`unlink(…)` runs
`onUnlink` while the token still works, then ends the link, so the account
answers `NotLinked` after it. `redeploy` offers every linked account to
`onLink` with `cause: "deploy"`; `leave(userId)` unlinks every account a
member linked. Only an account in `tokens` can be linked, and a hook has 30
seconds of the test clock.

What Executor does that a test repeats by hand: a failed link hook is
retried after 10 seconds, 1, 5 and 30 minutes with the same `id` (pass `id` to
repeat one); an unlink hook is never retried; a delivery may come again after
Executor restarts, with the same `id`. Causes are `link`, `deploy`, `unlink`
and `removed`. With `http` standing in for the provider, a test shows what the
hook registers, and that running it again registers nothing twice:

<!-- sample: samples/hooks.test.ts#hooks-test -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import "./hooks.ts";

// A stand-in for GitHub's repository hooks: it keeps what the app registers.
const registered: Array<{ readonly id: number; readonly config: { readonly url: string } }> = [];
const github = HttpClient.make((request) =>
  Effect.gen(function* () {
    if (request.method === "POST") {
      const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
      const hook = JSON.parse(new TextDecoder().decode(body)) as { config: { url: string } };
      registered.push({ id: registered.length + 1, config: hook.config });
      return HttpClientResponse.fromWeb(request, Response.json({ id: registered.length }));
    }
    if (request.method === "DELETE") {
      const id = Number(request.url.split("/").at(-1));
      registered.splice(
        registered.findIndex((hook) => hook.id === id),
        1,
      );
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
    }
    return HttpClientResponse.fromWeb(request, Response.json(registered));
  }),
);

it.effect("registers the webhook once, however often the link hook runs, and removes it", () =>
  Effect.gen(function* () {
    const app = yield* Testing.make(Layer.empty, {
      http: github,
      tokens: { "github:u1": "test-token" },
    });
    yield* app.link("github:u1");
    yield* app.link("github:u1", { cause: "deploy" });
    expect(registered.map((hook) => hook.config.url)).toEqual([
      "https://notes.example.com/webhooks/github",
    ]);
    yield* app.unlink("github:u1");
    expect(registered).toEqual([]);
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## The clock

The test clock starts at the real time the test starts. A test about a time of
day or a day of the week sets the clock itself with `now`, or it passes on some
days and fails on others:

<!-- sample: samples/clock.test.ts#clock -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Clock, Effect, Layer } from "effect";

it.effect("a test about a time of day sets the clock itself", () =>
  Effect.gen(function* () {
    // The clock starts at the real time the test runs, so a test about Friday at 17:00
    // must say so, or it passes on some days and fails on others.
    yield* Testing.make(Layer.empty, { now: new Date("2026-11-27T16:59:00Z") });
    expect(new Date(yield* Clock.currentTimeMillis).toISOString()).toBe("2026-11-27T16:59:00.000Z");
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## Answering as the service would

`http` replaces `fetch` for the app: its own requests and every linked
account's `http` go through it. Answer as the service does, from the
request's URL, method and headers. Query parameters are in
`request.urlParams`, not in `request.url`. Together with `advance`, this drives
background work too: a durable backfill, a scheduled sync, a retry.

<!-- sample: samples/upstream.test.ts#upstream -->

```ts
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "./accounts.ts";

// Answer as Gmail does. The app's own requests, and every linked account's http, go through it.
const fakeGmail = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      request.headers["authorization"] === "Bearer test-token-u1"
        ? Response.json({ emailAddress: "u1@example.com", messagesTotal: 3 })
        : new Response("unauthorized", { status: 401 }),
    ),
  ),
);

it.effect("reads the caller's inbox through their linked account", () =>
  Effect.gen(function* () {
    const inbox = yield* Testing.make(app, {
      http: fakeGmail,
      tokens: { "gmail:u1": "test-token-u1", slack: "xoxb-test" },
      settings: { SIGNING_SECRET: "test-secret" },
    });
    const call = yield* inbox.callTool("inbox_size", {}, { as: "u1" });
    expect(call.structured).toEqual({ email: "u1@example.com", messages: 3 });
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

A test passes here and the deploy can still fail: the deploy bundles the app
for Cloudflare Workers, where Node built-ins are not available. Deploy to a
local Executor (deploy.md) before you call it done.
