import { expect, layer } from "@effect/vitest";
import type { Page } from "playwright";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { createHash } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { Browser } from "../support/browser.ts";

const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

const source = `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema, Stream } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Many key service", label: "API key", hosts: ["api.example.com"] })

export const accounts = Accounts.declare({
  user: { mail: Provider.many(Key), single: Key }
})

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const fingerprint = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).pipe(Effect.map((d) => hex(d).slice(0, 16)))

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, name TEXT, id TEXT, at INTEGER)\`
    yield* sql\`INSERT INTO hook_calls VALUES (\${hook}, \${event.account.name}, \${event.account.id}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const Mailbox = Schema.Struct({ id: Schema.String, label: Schema.String })
const Picked = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.optionalKey(Schema.String),
  fingerprint: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String)
})
const Mailboxes = Tool.make("mailboxes", { success: Schema.Array(Mailbox) })
const Pick = Tool.make("pick", { parameters: Schema.Struct({ accountId: Schema.String }), success: Picked })
const Single = Tool.make("single", { success: Picked })
const Everyone = Tool.make("everyone", { success: Schema.Array(Schema.Struct({ id: Schema.String, userId: Schema.String })) })
const Hooks = Tool.make("hooks", { success: Schema.Array(Schema.Struct({ hook: Schema.String, name: Schema.String, id: Schema.String })) })

const Tools = Toolkit.make(Mailboxes, Pick, Single, Everyone, Hooks)

const fail = (error: any) =>
  Effect.succeed({ ok: false, error: String(error._tag), message: String(error.message), ...(error.url === undefined ? {} : { url: error.url }) })

const ToolsLive = Tools.toLayer(Effect.succeed({
  mailboxes: () =>
    Effect.map(accounts.user.mail.mine, (all) => all.map((account) => ({ id: account.id, label: account.label }))).pipe(Effect.orDie),
  pick: ({ accountId }) =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mail.pick(accountId)
      const token = yield* account.accessToken
      return { ok: true, id: account.id, fingerprint: yield* fingerprint(Redacted.value(token)) }
    }).pipe(Effect.catch(fail)),
  single: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.single.mine
      const token = yield* account.accessToken
      return { ok: true, fingerprint: yield* fingerprint(Redacted.value(token)) }
    }).pipe(Effect.catch(fail)),
  everyone: () =>
    Stream.runCollect(accounts.user.mail.all).pipe(
      Effect.map((all) => Array.from(all, (account) => ({ id: account.id, userId: account.userId ?? "" }))),
      Effect.orDie
    ),
  hooks: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, name TEXT, id TEXT, at INTEGER)\`
      return yield* sql<any>\`SELECT hook, name, id FROM hook_calls ORDER BY at\`
    }).pipe(Effect.orDie)
}))

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "many-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const narrowedSource = `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Many key service", label: "API key", hosts: ["api.example.com"] })

export const accounts = Accounts.declare({
  user: { mail: Key, single: Key }
})

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const fingerprint = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).pipe(Effect.map((d) => hex(d).slice(0, 16)))

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, name TEXT, id TEXT, at INTEGER)\`
    yield* sql\`INSERT INTO hook_calls VALUES (\${hook}, \${event.account.name}, \${event.account.id}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const Mail = Tool.make("mail", { success: Schema.String })
const Hooks = Tool.make("hooks", { success: Schema.Array(Schema.Struct({ hook: Schema.String, name: Schema.String, id: Schema.String })) })
const Tools = Toolkit.make(Mail, Hooks)

const ToolsLive = Tools.toLayer(Effect.succeed({
  mail: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mail.mine
      return yield* fingerprint(Redacted.value(yield* account.accessToken))
    }).pipe(Effect.orDie),
  hooks: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, name TEXT, id TEXT, at INTEGER)\`
      return yield* sql<any>\`SELECT hook, name, id FROM hook_calls ORDER BY at\`
    }).pipe(Effect.orDie)
}))

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "many-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "many-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Redeployed = Schema.Struct({
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
const Connection = Schema.Struct({ id: Schema.String });
const Completed = Schema.Struct({ id: Schema.String });
const Mailboxes = Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }));
const Picked = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.optionalKey(Schema.String),
  fingerprint: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
const Everyone = Schema.Array(Schema.Struct({ id: Schema.String, userId: Schema.String }));
const HookCalls = Schema.Array(
  Schema.Struct({ hook: Schema.String, name: Schema.String, id: Schema.String }),
);
const PageAccounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ account: Schema.String, state: Schema.String })),
    }),
  ),
});
const pages = "/dashboard/api/apps-host/apps";
const called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ ok: Schema.Literal(true), value: schema }),
    }),
  });

layer(TestLive, { excludeTestServices: true })("Local app accounts, several in one slot", (it) => {
  it.effect(scenarios.localAppsAccountsMany.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          browser = yield* Browser;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Many probe",
          files: [{ path: "index.ts", content: source }, manifest],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
        const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-many", {
          mode: "native",
        });
        const tool = <A>(label: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
          Effect.gen(function* () {
            const result = yield* client.use(label, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input },
                  },
                },
                undefined,
                { signal },
              ),
            );
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            const decoded = yield* Schema.decodeUnknownEffect(called(schema))(
              result.structuredContent,
            );
            return decoded.execution.value.value;
          });
        const connect = (requirement: string) =>
          Effect.flatMap(
            send("POST", "/v1/account-connections", {
              owner: "local",
              target: { app: app.id, requirement, scope: "user" },
            }),
            (response) => body(Connection, response),
          );
        const submit = (connection: { readonly id: string }, value: string, label: string) =>
          Effect.gen(function* () {
            const submitted = yield* send("POST", "/v1/account-connections/submit", {
              connection: connection.id,
              owner: "local",
              method: "key",
              label,
              fields: { api_key: value },
            });
            expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
            return (yield* body(Completed, submitted)).id;
          });
        const link = (requirement: string, value: string, label: string) =>
          Effect.flatMap(connect(requirement), (connection) => submit(connection, value, label));
        const linksOf = (name: string) =>
          Effect.map(
            Effect.flatMap(send("GET", `${pages}/${app.id}/accounts`), (reply) =>
              body(PageAccounts, reply),
            ),
            (page) =>
              (page.accounts.find((slot) => slot.name === name)?.links ?? []).filter(
                (entry) => entry.state === "linked",
              ),
          );
        const eventually = <A>(read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );

        expect(
          yield* tool("Mailboxes before linking", "mailboxes", {}, Mailboxes),
          "none linked yet is an empty list",
        ).toEqual([]);

        const work = yield* link("mail", "many-work-key", "Work");
        expect(yield* tool("Mailboxes after one", "mailboxes", {}, Mailboxes)).toEqual([
          { id: work, label: "Work" },
        ]);
        const home = yield* link("mail", "many-home-key", "Home");
        expect(
          yield* tool("Mailboxes after two", "mailboxes", {}, Mailboxes),
          "the second link adds, it does not replace the first",
        ).toEqual([
          { id: work, label: "Work" },
          { id: home, label: "Home" },
        ]);

        expect(yield* tool("Pick work", "pick", { accountId: work }, Picked)).toEqual({
          ok: true,
          id: work,
          fingerprint: fingerprint("many-work-key"),
        });
        expect(yield* tool("Pick home", "pick", { accountId: home }, Picked)).toEqual({
          ok: true,
          id: home,
          fingerprint: fingerprint("many-home-key"),
        });
        const stranger = yield* tool("Pick another", "pick", { accountId: "acct_other" }, Picked);
        expect(stranger).toMatchObject({
          ok: false,
          error: "NotLinked",
          message: "No mail account acct_other is linked for user:local.",
        });
        expect(stranger.url).toContain(`/apps/${app.id}`);

        expect(yield* tool("Everyone", "everyone", {}, Everyone)).toEqual([
          { id: work, userId: "local" },
          { id: home, userId: "local" },
        ]);

        const hooks = yield* eventually(
          tool("Link hooks", "hooks", {}, HookCalls),
          (calls) => calls.filter((call) => call.hook === "link").length >= 2,
        );
        expect(
          hooks.filter((call) => call.name === "mail"),
          "each account's link hook gets its own id, and adding one unlinks nothing",
        ).toEqual([
          { hook: "link", name: "mail", id: work },
          { hook: "link", name: "mail", id: home },
        ]);

        const first = yield* link("single", "single-first-key", "First");
        expect(yield* tool("Single first", "single", {}, Picked)).toMatchObject({
          ok: true,
          fingerprint: fingerprint("single-first-key"),
        });
        yield* link("single", "single-second-key", "Second");
        expect(
          yield* tool("Single second", "single", {}, Picked),
          "a single slot beside it still replaces",
        ).toMatchObject({ ok: true, fingerprint: fingerprint("single-second-key") });
        yield* eventually(tool("Single replaced", "hooks", {}, HookCalls), (calls) =>
          calls.some(
            (call) => call.hook === "unlink" && call.name === "single" && call.id === first,
          ),
        );
        expect(
          (yield* tool("Mailboxes after the single slot", "mailboxes", {}, Mailboxes)).map(
            (entry) => entry.id,
          ),
        ).toEqual([work, home]);

        const unnamed = yield* send("DELETE", `${pages}/${app.id}/accounts/mail/link`);
        expect(unnamed.status, "unlinking from a many slot names the account").toBe(400);
        expect(unnamed.body).toMatchObject({ _tag: "AccountNotNamed" });
        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        yield* browser.use("Open its accounts", (page) =>
          page.goto(`/apps/${app.id}?view=accounts`),
        );
        const mailSlot = (page: Page) => page.getByRole("region", { name: "Account mail" });
        const rows = yield* browser.use("The mail slot lists both accounts", (page) =>
          mailSlot(page)
            .getByRole("listitem")
            .filter({ hasText: "Home" })
            .waitFor()
            .then(() => mailSlot(page).getByRole("listitem").allInnerTexts()),
        );
        expect(rows.map((row) => row.split("\n")[0])).toEqual(["Work", "Home"]);
        expect(
          yield* browser.use("Each has its own Unlink", (page) =>
            mailSlot(page).getByRole("button", { name: "Unlink" }).count(),
          ),
        ).toBe(2);
        yield* browser.use("The mail slot offers another", (page) =>
          mailSlot(page).getByRole("button", { name: "Add another" }).waitFor(),
        );
        expect(
          yield* browser.use("The single slot does not", (page) =>
            page
              .getByRole("region", { name: "Account single" })
              .getByRole("button", { name: "Add another" })
              .count(),
          ),
        ).toBe(0);
        yield* browser.checkpoint("a many slot with two accounts");
        yield* browser.use("Unlink Home from the panel", (page) =>
          mailSlot(page)
            .getByRole("listitem")
            .filter({ hasText: "Home" })
            .getByRole("button", { name: "Unlink" })
            .click(),
        );
        yield* eventually(tool("Unlink hook", "hooks", {}, HookCalls), (calls) =>
          calls.some((call) => call.hook === "unlink" && call.name === "mail" && call.id === home),
        );
        yield* eventually(
          tool("Mailboxes after unlinking one", "mailboxes", {}, Mailboxes),
          (list) => list.length === 1,
        ).pipe(
          Effect.tap((list) =>
            Effect.sync(() =>
              expect(list, "unlinking one leaves the other").toEqual([{ id: work, label: "Work" }]),
            ),
          ),
        );
        expect(
          (yield* tool("Hooks after unlinking one", "hooks", {}, HookCalls)).filter(
            (call) => call.name === "mail" && call.hook === "unlink",
          ),
          "only the named account's unlink hook ran",
        ).toEqual([{ hook: "unlink", name: "mail", id: home }]);

        const racers = yield* Effect.forEach([1, 2, 3, 4], () => connect("single"));
        const raced = yield* Effect.forEach(
          racers,
          (connection, index) => submit(connection, `single-race-key-${index}`, `Race ${index}`),
          { concurrency: "unbounded" },
        );
        const left = yield* linksOf("single");
        yield* evidence.json("single-race.json", { raced, left });
        expect(left, "links racing into one single slot end with one").toHaveLength(1);
        expect(raced).toContain(left[0]?.account);
        const won = raced.indexOf(left[0]?.account ?? "");
        expect(yield* tool("Single after the race", "single", {}, Picked)).toMatchObject({
          ok: true,
          fingerprint: fingerprint(`single-race-key-${won}`),
        });

        const third = yield* link("mail", "many-third-key", "Third");
        expect(
          (yield* tool("Mailboxes before narrowing", "mailboxes", {}, Mailboxes)).map(
            (entry) => entry.id,
          ),
        ).toEqual([work, third]);
        const narrowing = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          app: app.id,
          files: [{ path: "index.ts", content: narrowedSource }, manifest],
        });
        expect(narrowing.status, JSON.stringify(narrowing.body)).toBe(200);
        const narrowed = yield* body(Redeployed, narrowing);
        yield* evidence.json("narrowed-deploy.json", narrowing.body);
        expect(
          (narrowed.warnings ?? []).filter((warning) => warning.code === "AccountsNarrowed"),
          "the deploy that narrows a many slot says how many it unlinked",
        ).toEqual([
          {
            code: "AccountsNarrowed",
            message:
              "mail (user) now holds one account per member: 1 linked account was unlinked, keeping the most recently linked.",
          },
        ]);
        expect(
          (yield* linksOf("mail")).map((entry) => entry.account),
          "the most recently linked account is kept",
        ).toEqual([third]);
        expect(yield* tool("Mail after narrowing", "mail", {}, Schema.String)).toBe(
          fingerprint("many-third-key"),
        );
        yield* eventually(tool("Narrowed unlink hook", "hooks", {}, HookCalls), (calls) =>
          calls.some((call) => call.hook === "unlink" && call.name === "mail" && call.id === work),
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
