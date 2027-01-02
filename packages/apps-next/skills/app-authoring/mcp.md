# Tools and the MCP server

The app runs its own MCP server at `/mcp`. Executor's agents reach the tools
through it, and its `instructions` become the app's `tools` skill.

## Tools

A tool is Effect's `Tool`, grouped in a `Toolkit`. Declare the parameters, the
success and the failures an agent should see. A declared failure reaches the agent (see
"Failures an agent can act on"); anything else is reported as an internal error
with a reference to the trace. A tool that takes nothing leaves `parameters`
out; `Schema.Struct({})` means the same.

<!-- sample: samples/tools.ts#tool -->

```ts
import { Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

export const Item = Schema.Struct({ id: Schema.Finite, title: Schema.String });

export const AddItem = Tool.make("add_item", {
  description: "Add an item to the caller's list",
  parameters: Schema.Struct({ title: Schema.String }),
  success: Item,
  failure: Session.NoSession,
});

export const ListItems = Tool.make("list_items", {
  description: "List the caller's items",
  success: Schema.Array(Item),
  failure: Session.NoSession,
});

export const Items = Toolkit.make(AddItem, ListItems);

export const ItemsLive = Items.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      add_item: ({ title }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const rows = yield* sql<typeof Item.Type>`
            INSERT INTO items (user_id, title, created_at)
            VALUES (${user.id}, ${title}, ${Date.now()})
            RETURNING id, title`.pipe(Effect.orDie);
          return rows[0]!;
        }),
      list_items: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          return yield* sql<typeof Item.Type>`
            SELECT id, title FROM items WHERE user_id = ${user.id} ORDER BY id`.pipe(Effect.orDie);
        }),
    };
  }),
);
```

<!-- /sample -->

## Failures an agent can act on

A declared failure reaches the agent, but how much of it does depends on its
schema. Executor adds no advice of its own to it: the agent gets the failure's
code, status and message, with no recovery, and `retryable` always false. When the
tool is not read-only, the message ends with "This call may have changed data.",
because a failure does not show what ran before it. One that is an `Error` with a message (every `Schema.TaggedError`,
`Accounts.NotLinked` among them) arrives as its message alone: its tag and
fields are dropped. One that is not an `Error` arrives as its encoded fields.
So declare a failure whose fields matter as a tagged struct:

<!-- sample: samples/failures.ts#failures -->

```ts
// An agent receives a declared failure's fields only when the failure is not an Error: Effect's
// McpServer sends an Error that has a message as that message alone. Declare it as a tagged
// struct, and map the account's NotLinked onto it.
export const LinkGitHub = Schema.TaggedStruct("NotLinked", {
  account: Schema.String,
  url: Schema.optionalKey(Schema.String),
  message: Schema.String,
});

export const Repos = Tool.make("my_repos", {
  description: "The caller's GitHub repositories",
  success: Schema.Array(Schema.String),
  failure: LinkGitHub,
  dependencies: [HttpClient.HttpClient],
});

export const ReposTools = Toolkit.make(Repos);

export const ReposLive = ReposTools.toLayer({
  my_repos: () =>
    Effect.gen(function* () {
      const github = yield* accounts.user.github.mine;
      yield* github.accessToken;
      return [] as ReadonlyArray<string>;
    }).pipe(
      Effect.catchTag("NotLinked", (error) =>
        Effect.fail(
          LinkGitHub.make({
            account: error.account,
            message: error.message,
            ...(error.url === undefined ? {} : { url: error.url }),
          }),
        ),
      ),
      Effect.catchIf(
        (error) => error._tag !== "NotLinked",
        (error) => Effect.die(error),
      ),
    ),
});
```

<!-- /sample -->

<!-- sample: samples/failures.test.ts#failures-test -->

```ts
it.effect("an agent receives the failure's fields: which account to link", () =>
  Effect.gen(function* () {
    const repos = yield* Testing.make(app, {});
    const call = yield* repos.callTool("my_repos", {}, { as: "u1" });
    expect(call.isError).toBe(true);
    expect(JSON.parse(call.text ?? "")).toMatchObject({ _tag: "NotLinked", account: "github" });
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## Tools that only read, and what stops the others

A tool not marked read-only is treated, on every host and in every mode, as a
tool that needs approval. Mark a tool `.annotate(Tool.Readonly, true)` only if
it changes nothing; a tool that sends, writes or deletes must not carry it.

What stops a call to a tool that isn't read-only depends on the connection's
mode, not only on the app:

| Mode      | What happens                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| automatic | Nothing stops it. The default for an API key at the plain `/mcp` on self-host and Cloud                                                           |
| native    | Executor asks nothing. The agent's own client must confirm `call`, which is marked destructive                                                    |
| model     | The agent's `execute` (or `call`) answers `approval-required` with the tool, its input and an approval request; the agent continues with `resume` |
| browser   | The person gets a link and approves there; the agent then calls `resume`                                                                          |

On local, the plain `/mcp` URL is model mode. So don't rely on approval alone
to guard a send: with an API key in automatic mode, a tool that isn't
read-only runs at once. A tool that only reads says so, and runs at once in
every mode:

<!-- sample: samples/readonly.ts#readonly -->

```ts
// A tool that only reads says so. Any other tool is treated as needing approval, and what
// stops it depends on the connection's mode.
export const CountItems = Tool.make("count_items", {
  description: "How many items the caller has",
  success: Schema.Struct({ items: Schema.Finite }),
}).annotate(Tool.Readonly, true);
```

<!-- /sample -->

## Mount it

Request-scoped: each request runs its own server and leaves nothing behind,
which is what an app that is stopped between requests needs. Accept only the
`2026-07-28` protocol.

<!-- sample: samples/server.ts#server -->

```ts
import { McpServer } from "apps";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { Items, ItemsLive } from "./tools.ts";

export const Mcp = McpServer.toolkit(Items).pipe(
  Layer.provide(ItemsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "items",
      version: "1.0.0",
      instructions: "Each member keeps a list. add_item adds to it; list_items reads it.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
```

<!-- /sample -->

A part (`Mcp.proxy`, `OpenApi.tools`, `GraphQl.tools`, `RemoteMcp.proxy`, or your own
`McpServer.toolCatalog`) needs the server from `apps`: `import { McpServer } from "apps"`.
Its `layerHttpRequestScoped` is Effect's with the parts' catalogs added, and toolkits work
the same under it. Under Effect's own server, the app fails to typecheck with
`ToolCatalogs` missing.

## Serve tools from an Effect MCP client

`Mcp.proxy` takes an Effect `McpClient` layer. Each listing or call opens its own
client and closes it when the request ends. A call looks up the tool on the same
connection it uses to call it. The proxy serves tools only. For a remote server
with resources, prompts or skills, use `RemoteMcp.proxy`.

On **Local**, use `McpClient.layerStdio` to start a server installed on that
machine. Set the executable and arguments for your server and choose the protocol
it speaks. An upstream tool named `echo` appears as `local.echo` on this app.
Keep credentials out of command arguments.

<!-- sample: samples/stdio.ts -->

```ts
import { Mcp, McpServer } from "apps";
import { Layer } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

export const app = Mcp.proxy({
  prefix: "local",
  client: McpClient.layerStdio({
    name: "my-app",
    version: "1.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make("node", ["/path/to/server.mjs"]),
  }),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "my-app",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
```

<!-- /sample -->

A command gets a short list of environment variables: `PATH`, the home and
temporary folders, language, display, proxy and certificate settings. A
proxy address that holds a login is not among them. Without
`env` it gets that list. With `env` and `extendEnv: true` it gets the list and
your values, and yours win. With `env` alone it gets only your values, so set
`PATH` too. Keep a key the command needs in `Settings.secret` and pass it in
`env`. On Linux and macOS, Executor asks the person's login shell for its `PATH`
and adds those folders, which often hold `npx` and `uvx`. The person who runs
Executor can allow further variables of their own by
name in `EXECUTOR_COMMAND_VARIABLES`. When a call fails and the command or its
error output names a variable Executor did not pass, the error names it. It also
says when a proxy address with a login was not passed.

Local apps can run direct commands as the user running Executor, with that
user's access to files. Only install
local apps you trust. Use `ChildProcess.make` with piped standard streams.
Shell mode and pipelines are unsupported. Cloud and self-hosted apps cannot
start processes.

## An HTTP API from its OpenAPI document

`OpenApi.tools`, imported from `apps/openapi`, turns an OpenAPI document into tools of your MCP server: one tool per operation, named `<prefix>.<operationId>`. Merge it beside your toolkits under `McpServer.layerHttpRequestScoped`.

<!-- sample: samples/openapi/index.ts#openapi -->

```ts
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

const Stripe = OpenApi.tools({
  prefix: "stripe",
  description: "Stripe customers, charges and refunds.",
  source: { url: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json" },
  allowedOrigin: "https://api.stripe.com",
  http: Effect.map(accounts.app.stripe, (account) => account.http),
  operations: { allow: ["GetCustomers", "GetCharges", "PostRefunds"] },
});

export const app = Layer.mergeAll(Stripe).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "stripe-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
```

<!-- /sample -->

`./accounts.ts` declares the Stripe account as [Declare them](accounts.md#declare-them) shows. The
provider's `hosts` must include the API's host, or `account.http` does not send its key there:

<!-- sample: samples/openapi/accounts.ts#openapi-accounts -->

```ts
import { Accounts, Provider } from "apps";

export const accounts = Accounts.declare({
  app: {
    stripe: Provider.apiKey({ name: "Stripe", label: "Secret key", hosts: ["api.stripe.com"] }),
  },
});
```

<!-- /sample -->

**The options:**

- **`source`:** `{ url }`, or `{ document }` with the parsed document.
  - The document is compiled when the app is deployed and kept in the app's key-value store. A call reads only its own operation.
  - A `{ url }` document is used for `freshFor` (5 minutes). For `staleFor` (1 day) after that, a listing answers the stored copy at once and reloads the document in the background; a failed reload is tried again after 30 seconds, doubling up to an hour.
  - Each tool's input and output schema is listed with the definitions it reaches, up to 256 KB each. A larger output schema is left out, and a larger input schema names its definitions instead of including them; a call still checks its input against the whole schema.
  - A `{ url }` document is fetched following up to three redirects within its own origin, and must finish within 60 seconds. A relative server in it resolves against the address the document came from.
  - A document is refused past 40 MB, past 10,000 operations, when it nests deeper than 256 levels, when its YAML aliases expand it past 100 MB, or when its references expand past 2,000,000 objects or 256 levels. An answer nested deeper than 256 levels fails that call.
  - For a document that needs an account to fetch, fetch it in your own code and pass `{ document }`.
- **`allowedOrigin`:** the origin, or origins, requests go to. Operations whose server is elsewhere are left out, and nothing is ever sent anywhere else.
- **`http`:** how requests are sent, run for each call as the caller.
  - Each member's own account: `Effect.map(accounts.user.x.mine, (a) => a.http)`.
  - One shared account: `accounts.app.x`.
  - Default: the app's own client, for an open API.
  - Credentials come only from `http`. The document's `securitySchemes` are not used.
- **`description`:** required. One sentence saying what these tools are for.
- **`operations`:** `{ allow: [...] }` or `{ block: [...] }`, by operationId. An operation left out is neither listed nor callable.
- **`approval`:** `({ tool, input }) => "ask" | "allow" | undefined`, asked before each call.
- **`provided`:** `{ name: effect }`. Fills a path, query or header parameter, or a top-level body property, of that name on every call, as the caller.
  - The model never sees it, and a value it sends under that name is dropped.
  - A name no operation takes fails the deploy.

**What each tool takes and does:**

- **Input:** `{ path, query, headers, body, contentType }`, as the operation declares them.
- **Read-only:** GET, HEAD and OPTIONS are read-only; every other method is a write, which a person approves unless `approval` says otherwise.
- **Failures:** an API's failure is an error result whose `structuredContent.kind` is `unauthorized`, `forbidden`, `rate_limited`, `unavailable` or `failed`, with the API's declared error when the document has one for that status.
- **Linking:** a member who has not linked the account gets `{ _tag: "NotLinked", account, url }`.
- **The answer:**
  - An operation that answers a JSON object returns it as the result's structured content:
    `.structured` in `apps/testing`.
  - Any other answer (a JSON array, a string, a number, or `null` for a 204 or a HEAD) is the
    result's text, the JSON of the value, with no structured content: `.text` in
    `apps/testing`, read with `JSON.parse`.
  - A tool whose every response is an object also publishes that schema as its `outputSchema`.
- **Approval in tests:** Executor asks before a write, and `apps/testing` does not, so a write
  runs straight through there. `approval(name, args, { as })` in `apps/testing` says what
  Executor would be told before the call (testing.md).
- **Redirects:** the part follows a redirect only within the request's own origin. An
  account's `http` may follow a redirect to another host its provider declares, without the
  credential, and refuses any other host.
  - An `http` of your own must leave redirects to the part. A client that follows them itself
    (`HttpClient.followRedirects`, or a loop of your own) sends the request wherever the API
    points, credential included if your client adds it after the redirect, and its answer
    comes back as the API's. The part never sees those hops, so it cannot stop them.

## A GraphQL endpoint as tools

`GraphQl.tools`, imported from `apps/graphql`, serves a GraphQL endpoint's root fields as tools of your app's MCP server,
called as the caller. Every root query field is a tool `<prefix>.query_<field>` and every root
mutation field a tool `<prefix>.mutation_<field>`. Subscriptions are not served. A query is
read-only and a mutation is not.

<!-- sample: samples/graphql/index.ts#graphql -->

```ts
import { McpServer } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

export const Linear = GraphQl.tools({
  prefix: "linear",
  description: "Linear issues, projects and teams.",
  url: "https://api.linear.app/graphql",
  http: Effect.map(accounts.user.linear.mine, (account) => account.http),
  operations: { block: ["mutation_deleteIssue"] },
});

export const app = Layer.mergeAll(Linear).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "linear-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
```

<!-- /sample -->

- **`prefix` and `description` are required.** The description heads the part's
  instructions on discovery, under `## <prefix>`.
- **`http`** is run on each request, so it is the caller's. With
  `accounts.user.x.mine` each member reaches the endpoint with their own account. Leave it
  out for an open endpoint, which uses the app's own `HttpClient`. To place a key yourself,
  map the client's requests (`HttpClient.mapRequestEffect`) with the account's `credential`.
- **A tool's input is `{ arguments, select? }`.** `arguments` are the field's arguments.
  `select` is the fields to return for an object result, such as `id title assignee { name }`.
  Without `select`, the field's scalar fields are returned.
- **`operations`** is `{ allow: [...] }` or `{ block: [...] }`, by the tool's name without
  the prefix (`query_issues`, `mutation_deleteIssue`). A tool left out is neither listed nor
  callable. A name the endpoint does not have is written to the app's log.
- **`provided`** is arguments the app fills and the model never sees, by argument name:
  `provided: { teamId: Effect.succeed("…") }`. Each is removed from every field that has an
  argument of that name and filled on each call, as the caller. A value the model sent under
  that name is dropped.
- **`approval`** is `({ tool, input }) => "ask" | "allow" | undefined`, by the tool's name without
  the prefix: `"ask"` asks the person before the call, `"allow"` skips the ask a mutation would
  get, and `undefined` keeps Executor's default.
- **The endpoint is introspected at a listing, as the caller.** The catalog is kept in the
  app's `KeyValueStore`: per member when `http` gives the caller's account, and once for the
  app otherwise.
  - Within five minutes a listing reads the kept catalog.
  - After that it introspects again. If that fails, a catalog under a day old still lists.
    Listings that arrive while an introspection runs wait for that one, for the same member
    (or the app); one of them going away does not fail the others.
  - Members whose endpoint answers the same schema keep one copy of it.
  - A call never introspects: it reads its own field from the kept catalog.
  - Executor's own listing gets each tool's summary, and asks for its input schema when it
    needs it; other MCP clients list whole tools.
  - Each tool's input schema holds the input types its arguments reach. Past 512 KiB for one
    tool, or 8 MiB for them all (largest first), a tool's input object arguments are named by
    their GraphQL type instead of described, and the app's log says which tools. Every field
    stays listed and callable.
  - The kept catalog belongs to the account that listed it. After a member links another
    account in the slot, calls go out with the new account at once, and the listed operations
    catch up at their next listing. A call the new account's schema lacks is refused by the
    endpoint.
- **Credentials stay on the endpoint's origin.** A redirect on the endpoint's origin is
  followed, at most three times. One to another origin is not: the call fails, and the app's
  log names the origin it was sent to. A `url` may not carry a user, a password or a fragment.
- **Failures:**
  - The `errors` the endpoint answers reach the caller as an error result, bounded to five
    errors with `message`, `path` and `code`, beside any partial `data`.
  - An HTTP failure says only its kind (`unauthorized`, `forbidden`, `rate_limited`,
    `unavailable`, `rejected`).
  - A request that takes longer than 30 seconds is `unavailable`.
  - A member who has not linked the account sees none of the part's tools: the app lists its
    `connect` tool in their place (accounts.md, "What an agent sees before a member links"), and
    a call by name answers `NotLinked`, with the page where the account is linked.
  - A member whose account needs reconnecting sees the part as unavailable, with the kind
    `needs-reconnection`, rather than its kept tools.

## Skills from a repository or a published index

`Skills.github` and `Skills.wellKnown`, from `"apps/skills"`, serve skills read from a source
as your app's own, through your MCP server, with the caller's credentials. Skills you register
with `McpServer.skill` come first and keep their URIs.

<!-- sample: samples/skills-source/index.ts#skills-source -->

```ts
import { McpServer } from "apps";
import { Skills } from "apps/skills";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

export const TeamSkills = Skills.github({
  repo: "acme/agent-skills",
  path: "skills",
  ref: "main",
  http: Effect.map(accounts.app.github, (account) => account.http),
});

export const Mcp = Layer.mergeAll(TeamSkills).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "team-skills",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
```

<!-- /sample -->

- **`Skills.github({ repo, path?, ref?, http?, api? })`:**
  - **What is a skill:** every directory under `path` that holds a `SKILL.md` is served as
    `skill://<its directory under path>/SKILL.md`, with all its files.
  - **The requests, against `api`** (default `https://api.github.com`):
    `GET /repos/{repo}/commits/{ref}` with `Accept: application/vnd.github.sha` names the commit;
    `GET /repos/{repo}/git/trees/{commit}?recursive=1` lists its files; and
    `GET /repos/{repo}/git/blobs/{sha}` with `Accept: application/vnd.github.raw` reads each one.
  - **Read once per commit:** each request names the commit again, but files are read only for a
    commit not seen before. They are kept in the app's `KeyValueStore`, per member when `http`
    is the caller's account.
  - **A private repository:** give `http` an account's client, a member's own
    (`accounts.user.x.mine`) or the app's.
- **`Skills.wellKnown({ url, http? })`:**
  - **The index:** `url` is a site (its `/.well-known/agent-skills/index.json` is read), a
    directory (its `index.json`), or the index itself. The index is
    `{ "skills": [{ "name", "version"?, "files": ["SKILL.md", …] }] }`.
  - **The files:** each is read from `<the index's directory>/<name>/<file>`, and the skill is
    served as `skill://<name>/SKILL.md`.
  - **When it is read again:** when every entry has a `version`, the files are read once per set
    of names, versions and files. Without versions they are read on every request.
  - **Refused:** an index that changes while its files are read, and a file path that leaves its
    skill.
- **What a skill holds:**
  - A `SKILL.md` with frontmatter whose `name` is its directory's name. A skill without one is
    left out, and the app's log names it.
  - At most 512 files and 16 MiB a skill, 2 MB a file, and 1,000 files and 20 MB for a
    source. A skill past these is left out, and the app's log names the file.
- **When the source fails:** its skills are left out and the app's log says which catalog did not
  list; the app's other skills are still served. When every skill source fails, the skills
  request fails, with a text naming the source. Tools and other parts answer as before.
- **In `apps/testing`:** `listSkills({ as })` and `readSkill(uri, { as })` read the served
  skills (testing.md).

## Events the server announces

An app's MCP server can announce events for others to subscribe to.
`McpServer.event` declares one, and `McpServer.events` registers it on the
server, beside its toolkits:

<!-- sample: samples/events/index.ts#events -->

```ts
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const Issue = Schema.Struct({ repo: Schema.String, number: Schema.Finite, title: Schema.String });

export const IssueOpened = McpServer.event("issue.opened", {
  description: "An issue was opened in a watched repository.",
  payload: Issue,
  filters: ["repo"],
});

const OpenIssue = Tool.make("open_issue", {
  description: "Record an issue and announce it",
  parameters: Issue,
  success: Schema.Struct({ opened: Schema.Boolean }),
});

const Tools = Toolkit.make(OpenIssue);

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      open_issue: (issue) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO issues (repo, number, title) VALUES (${issue.repo}, ${issue.number}, ${issue.title})`;
              yield* IssueOpened.emit(issue, { id: `${issue.repo}#${issue.number}` });
              return { opened: true };
            }),
          )
          .pipe(Effect.orDie),
    };
  }),
);

const Mcp = Layer.mergeAll(McpServer.toolkit(Tools), McpServer.events(IssueOpened)).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "issues",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
```

<!-- /sample -->

- **`McpServer.event(name, { description, payload, filters })`:** `name` is dotted
  lower-case words, such as `issue.opened`, of at most 64 characters;
  `payload` is the event's schema; `filters` names payload fields, each a
  string, number or boolean, that a subscriber may filter on.
- **`McpServer.events(...events)`:** the server lists them in its
  `events/list` answer and advertises `capabilities.events`, and Executor
  learns them at deploy. A deploy that declares an event no server registers
  is refused, naming it. An `emit` of one fails with `EventNotRegistered`.
- **`emit(data, { id?, occurredAt?, member?, account? })`:** writes the event to the app's own
  database on the current connection. Inside `sql.withTransaction` it commits
  or rolls back with the transaction; outside one it is kept even if the
  handler fails afterwards. An event is identified by its name and `id`: two
  emits of `issue.opened` with one `id` are one event, while `issue.opened` and
  `issue.updated` emitted with the same `id` are two. Without an `id`, each
  emit is a new one. `emit` works in any tool, route, workflow,
  activity or scheduled job.
- **Limits:** an event's data is at most 250 KiB of JSON, and its `id` at most
  200 characters; past either, `emit` fails with `EventRefused`. An event
  waits in the app's database until Executor takes it; one Executor has not
  taken three days after it was written is dropped, and the app's records
  say how many were dropped and when the oldest was written.
- **Subscribing and delivery:** Executor answers `events/subscribe` and
  `events/unsubscribe` for the app and delivers by webhook; the app never sees a
  subscription or a subscriber's address. An MCP connection subscribes through
  Executor's endpoint, by the event's name `<slug>.<event>` or with
  `executor.app_event`; the subscription belongs to the connection's grant. A subscribe at the app's
  own address carries no grant and is refused, naming Executor's endpoint.
- **Who receives an event:** `member` names the member an event is for, by
  the user id an account or session gives (`account.userId`, the caller's
  `session.user.id`): only that member's subscriptions receive it. A member's
  `account` names the member too. With neither, every matching subscription of
  anyone who may use the app receives it. Nothing is inferred from whose call,
  run or webhook emitted the event, so **an event about one person's data must
  pass `account` or `member`**: leaving both out sends it to everyone who may
  use the app. An empty `member` is refused; a member
  who may not use the app, or does not exist, gets nothing, and Executor
  records the event as refused. `issue.opened` above names no member: a watched
  repository is the team's.
- **The account an event came from:** pass `account` for an event that comes
  from a member's account. An MCP connection limited to some of a member's
  accounts receives an event only when it names one of them. A connection that
  runs the app only as itself receives only events that name no account. Pass
  the account object the data was read with: the event names the account whose
  credential it used, and an account that has used none asks for its
  credential, so it must be linked. Where the data was read earlier, such as
  in a workflow's activity, keep the credential's `accountId` with it and pass
  `{ id, userId }`. The app's own accounts name nobody. A webhook for one
  member's own repository passes its account:

<!-- sample: samples/events/for-member.ts#for-member -->

```ts
import { Accounts, McpServer, Webhooks } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub } });

export const PullRequestOpened = McpServer.event("pull_request.opened", {
  description: "A pull request was opened on one of your repositories.",
  payload: Schema.Struct({ repository: Schema.String, title: Schema.String }),
  filters: ["repository"],
});

const Delivery = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.String,
    repository: Schema.Struct({ full_name: Schema.String }),
    pull_request: Schema.Struct({ title: Schema.String }),
  }),
);

export const PullRequests = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/github",
  state: Schema.Struct({ hookId: Schema.Number, repository: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    account.http
      .execute(
        HttpClientRequest.post("https://api.github.com/repos/acme/web/hooks").pipe(
          HttpClientRequest.bodyJsonUnsafe({
            events: ["pull_request"],
            config: { url: callbackUrl, content_type: "json", secret: Redacted.value(secret) },
          }),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.Number }))),
        Effect.map((hook) => ({ hookId: hook.id, repository: "acme/web" })),
      ),
  unregister: ({ account, state }) =>
    account.http
      .del(`https://api.github.com/repos/${state.repository}/hooks/${state.hookId}`)
      .pipe(Effect.asVoid),
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const event = yield* Schema.decodeUnknownEffect(Delivery)(
        new TextDecoder().decode(delivery.body),
      );
      if (event.action !== "opened") return;
      // The repository is this member's: the event is for them alone.
      yield* PullRequestOpened.emit(
        { repository: event.repository.full_name, title: event.pull_request.title },
        { id: delivery.headers["x-github-delivery"] ?? "", account },
      );
    }),
});

const Mcp = McpServer.events(PullRequestOpened).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "pull-requests",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(PullRequests, Mcp);
```

<!-- /sample -->

In `apps/testing`, `events` reads what the app emitted (testing.md):

<!-- sample: samples/events/index.test.ts#events-test -->

```ts
it.effect("announces an opened issue once, for its repository", () =>
  Effect.gen(function* () {
    const issues = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
    });
    yield* issues.callTool(
      "open_issue",
      { repo: "acme/api", number: 7, title: "Broken" },
      { as: "u1" },
    );
    expect((yield* issues.events).map(({ name, id, data }) => ({ name, id, data }))).toEqual([
      {
        name: "issue.opened",
        id: "acme/api#7",
        data: { repo: "acme/api", number: 7, title: "Broken" },
      },
    ]);
  }).pipe(Effect.scoped),
);
```

<!-- /sample -->

## A handler's own services

A handler cannot carry a requirement. Name what it uses in `dependencies`;
the toolkit's layer then provides it.

<!-- sample: samples/dependencies.ts#dependencies -->

```ts
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Workflow, WorkflowEngine } from "effect/workflow";

export const Export = Workflow.make("Export", {
  payload: { userId: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ userId }) => userId,
});

// A handler may not require a service by itself: name what it uses in `dependencies`.
export const StartExport = Tool.make("start_export", {
  parameters: Schema.Struct({ userId: Schema.String }),
  success: Schema.String,
  dependencies: [WorkflowEngine.WorkflowEngine],
});

export const ExportTools = Toolkit.make(StartExport).toLayer({
  start_export: ({ userId }) => Export.execute({ userId }, { discard: true }).pipe(Effect.orDie),
});
```

<!-- /sample -->

## Asking the person a question

`McpServer.elicit` does not work on the request-scoped server. Use `Ask.ask`
from `apps` and mount `Ask.layer` beside the toolkit. The question goes back to
the agent as "input required"; when the answer arrives, **the handler runs
again from the top**, so ask before you do anything with a side effect. A
question survives the app being stopped between asking and answering.

Who answers depends on the mode. In native mode the person answers in the
agent's own client. In the other modes the question comes back to the agent,
which shows it and answers with `resume`. A tool that isn't read-only and asks
is approved first (as above), then asks its question.

<!-- sample: samples/ask.ts#ask -->

```ts
import { Ask, Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

export const ClearItems = Tool.make("clear_items", {
  description: "Delete all of the caller's items, after asking",
  success: Schema.String,
  failure: Session.NoSession,
});

export const ClearTools = Toolkit.make(ClearItems).toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      clear_items: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          // Everything before the question runs again when the answer arrives: ask first.
          const { confirm } = yield* Ask.ask({
            message: "Delete all your items?",
            schema: Schema.Struct({ confirm: Schema.Boolean }),
          });
          if (!confirm) return "Kept your items";
          yield* sql`DELETE FROM items WHERE user_id = ${user.id}`.pipe(Effect.orDie);
          return "Deleted your items";
        }).pipe(Effect.catchTag("ElicitationDeclined", () => Effect.succeed("Kept your items"))),
    };
  }),
);
// Mount Ask.layer beside McpServer.toolkit(...) on the same MCP server.
```

<!-- /sample -->

## Skills

A `skills/<name>/SKILL.md` in the app is served by its MCP server with
`McpServer.skill`; the build bundles `.md` files as text.

A skill your MCP server serves (`McpServer.skill`, `McpServer.skillCatalog`, `Skills.github`,
`Skills.wellKnown`) replaces a packaged `skills/<name>/` of the same name: agents see one skill of
that name, yours, and Executor logs a warning naming the packaged skill it replaced. An app that
serves no packaged skills ships no `skills/` folder; guides kept in another folder are served with
`apps/source` and `McpServer.skillCatalog`.

<!-- sample: samples/skill.ts#skill -->

```ts
import { McpServer } from "apps";

import itemsSkill from "./skills/items/SKILL.md" with { type: "text" };

// Served by the app's own MCP server under MCP's Skills extension.
export const ItemsSkill = McpServer.skill({
  uri: "skill://items/SKILL.md",
  files: { "SKILL.md": itemsSkill },
});
// Merge it with the toolkit, then provide the MCP server layer to both:
// Layer.mergeAll(McpServer.toolkit(Items), Ask.layer, ItemsSkill).pipe(Layer.provide(...))
```

<!-- /sample -->

## MCP Apps: a tool's `_meta` and the app's resources

Through Executor's agents (`call`, `execute`), a tool's result arrives, but its
`_meta` and the app's resources do not. Executor's `/mcp` also lists each tool
that has a `_meta.ui` page natively as `<app slug>.<tool>`, serves its `ui://`
page, and runs a call of it as a `call` of that tool, with the same audience,
grant and approval rules.

To make a tool an MCP App:

- **Give the tool its `_meta.ui`:**
  `Tool.annotate(Tool.Meta, { ui: { resourceUri: "ui://<app>/<page>.html" } })`.
- **Serve that `ui://` resource** from the app's MCP server, with the MIME type
  `text/html;profile=mcp-app`, its HTML being the page.
- **The page speaks the MCP Apps handshake** (the public MCP Apps
  specification): it sends `ui/initialize`, then receives the tool's result in
  `ui/notifications/tool-result`.
- **Render from `structuredContent`:** a Toolkit handler can't set the call
  result's own `_meta`, so put what the page needs in the tool's result.
- **Only tools with a page are listed natively.** Every other tool stays behind
  `search` and `call`.
- **A tool only the page calls** declares `visibility: ["app"]` beside its
  `resourceUri`. `/mcp` lists it natively with that visibility, so the MCP Apps
  host keeps it from the model and lets the page call it; `search`, `describe`
  and `call` leave it out.
- **The page calls back by `<app slug>.<tool>`,** the name `/mcp` lists. `/mcp`
  serves every app on one connection and a page's `tools/call` does not say
  which app's page sent it, so a bare tool name is not resolved to an app. A
  page that must not know its slug reads the name of the tool that opened it
  from `hostContext.toolInfo.tool.name` in the host's `ui/initialize` answer
  and keeps everything before the tool's own name; the specification lets a
  host leave `toolInfo` out.

<!-- sample: samples/mcp-app.ts#mcp-app -->

```ts
// An MCP App: a tool whose `_meta.ui` names a `ui://` page, and that page served as a resource.
// A client that supports MCP Apps (at Executor's `/mcp`) shows the page with the tool's result;
// others get the result alone.
const listUri = "ui://items/list.html";
const mcpAppMimeType = "text/html;profile=mcp-app";

export const ShowItems = Tool.make("show_items", {
  description: "The caller's items, shown as a list by clients that support MCP Apps",
  success: Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Meta, { ui: { resourceUri: listUri } });

export const ItemTools = Toolkit.make(ShowItems);
export const ItemToolsLive = ItemTools.toLayer({
  // The page renders from this result's structuredContent: a handler can't set the result's own `_meta`.
  show_items: () => Effect.succeed({ items: [{ id: "1", text: "milk" }] }),
});

// The page speaks the MCP Apps handshake with its host, then renders each tool result it is sent.
const script = `
let id = 0;
const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
window.addEventListener("message", ({ data }) => {
  if (data?.jsonrpc !== "2.0") return;
  if (data.id === 1) send({ method: "ui/notifications/initialized" });
  if (data.method === "ui/notifications/tool-result") {
    const items = data.params?.structuredContent?.items ?? [];
    document.getElementById("items").replaceChildren(
      ...items.map((item) => Object.assign(document.createElement("li"), { textContent: item.text })),
    );
  }
});
send({
  id: ++id,
  method: "ui/initialize",
  params: { protocolVersion: "2026-01-26", appInfo: { name: "items", version: "1.0.0" }, appCapabilities: {} },
});
`;

export const ItemList = McpServer.resource({
  uri: listUri,
  name: "Items",
  mimeType: mcpAppMimeType,
  content: Effect.succeed({
    contents: [
      {
        uri: listUri,
        mimeType: mcpAppMimeType,
        text: `<!doctype html><html><body><ul id="items"></ul><script>${script}</script></body></html>`,
        _meta: { ui: { prefersBorder: true } },
      },
    ],
  }),
});
// Mount both on the app's MCP server:
// Layer.mergeAll(McpServer.toolkit(ItemTools).pipe(Layer.provide(ItemToolsLive)), ItemList)
```

<!-- /sample -->

## Results

A string result arrives JSON-quoted in `content`; the value itself is in
`structuredContent`. Agents read `structuredContent`.
