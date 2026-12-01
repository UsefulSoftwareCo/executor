import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Fiber, FileSystem, Path, Redacted, Schedule, Schema } from "effect";
import { createHash } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { Browser } from "../support/browser.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";
import { appsManifest } from "../support/apps-release.ts";
import { serverControl } from "../support/server-control.ts";

const wakeSpacingMs = Number(
  scenarios.localAppsAccountsWakeBudget.serverEnvironment?.EXECUTOR_TEST_APPS_HOST_WAKE_SPACING_MS,
);

const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

const appSource = (
  issuer: string,
  shape: {
    readonly secondKey: "user" | "app";
    readonly apiSecretAsText?: true;
    readonly hangingLinkHook?: true;
    readonly slowLinkHook?: true;
    readonly reportsHooks?: true;
  },
) => `
import { Accounts, Provider, Settings } from "apps"
import { Config, Cron, Effect, Layer, Redacted, Schema, Stream } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { env } from "cloudflare:workers"

const ApiKey = Provider.apiKey({ name: "Fake key service", label: "API key", hosts: ["api.example.com"] })
const Shared = Provider.apiKey({ name: "Fake shared service", label: "Token" })
const OAuth = Provider.oauth2({
  name: "Fake OAuth service",
  discover: ${JSON.stringify(issuer)},
  scopes: ["read"],
  hosts: [${JSON.stringify(new URL(issuer).host)}],
  check: ${checkSource(`${issuer}/me`, { externalId: "id", username: "login" })}
})

export const accounts = Accounts.declare({
  user: { key: ApiKey, oauth: OAuth${shape.secondKey === "user" ? ", second: ApiKey" : ""} },
  app: { shared: Shared${shape.secondKey === "app" ? ", second: ApiKey" : ""} }
})

export const settings = Settings.declare({
  TIME_ZONE: Settings.text("Time zone", { default: "UTC", check: Effect.void }),
  HOOK_SECRET: Settings.generated(),
  API_SECRET: ${shape.apiSecretAsText === true ? 'Settings.text("API secret")' : 'Settings.secret("API secret")'}
})

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (id TEXT, hook TEXT, cause TEXT, name TEXT, owner TEXT, label TEXT, external_id TEXT, token TEXT, at INTEGER)\`
    const token = yield* event.account.credential.pipe(
      Effect.flatMap((credential) => fingerprint(Redacted.value(credential.token))),
      Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag)))
    )
    yield* sql\`INSERT INTO hook_calls VALUES (\${event.id}, \${hook}, \${event.cause}, \${event.account.name}, \${event.account.userId ?? "app"}, \${event.account.label ?? ""}, \${event.account.externalId}, \${token}, \${Date.now()})\`
    ${shape.reportsHooks === true ? `yield* Effect.promise(() => fetch(${JSON.stringify(issuer)} + "/heard?hook=" + hook + "&name=" + event.account.name + "&cause=" + event.cause))` : ""}
  })

export const hooks = Accounts.hooks(accounts, {
  onLink: ${
    shape.hangingLinkHook === true
      ? '(event) => (event.account.name === "oauth" ? Effect.never : record("link")(event))'
      : shape.slowLinkHook === true
        ? '(event) => record("link-started")(event).pipe(Effect.andThen(Effect.sleep("7 seconds")), Effect.andThen(record("link")(event)))'
        : 'record("link")'
  },
  onUnlink: record("unlink")
})

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS ticks (at INTEGER)\`
    yield* sql\`INSERT INTO ticks VALUES (\${Date.now()})\`
  }).pipe(Effect.orDie)
})

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const fingerprint = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).pipe(Effect.map((d) => hex(d).slice(0, 16)))

const Outcome = Schema.Struct({
  ok: Schema.Boolean,
  fingerprint: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  error: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String)
})

const describe = (account: Effect.Effect<Accounts.Account, unknown, any>) =>
  Effect.gen(function*() {
    const credential = yield* (yield* account).credential
    return {
      ok: true,
      fingerprint: yield* fingerprint(Redacted.value(credential.token)),
      expiresAt: credential.expiresAt
    }
  }).pipe(
    Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag), ...(error.url === undefined ? {} : { url: error.url }) }))
  )

const userAccount = (name: string) => (accounts.user as Record<string, Accounts.UserAccount>)[name]!

const TokenTool = Tool.make("token", { parameters: Schema.Struct({ name: Schema.String }), success: Outcome })
const AppTokenTool = Tool.make("app_token", { parameters: Schema.Struct({ name: Schema.String }), success: Outcome })
const OwnersTool = Tool.make("owners", {
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.Array(Schema.Struct({ userId: Schema.NullOr(Schema.String), label: Schema.NullOr(Schema.String) }))
})
const RejectTool = Tool.make("reject", { parameters: Schema.Struct({ name: Schema.String }), success: Outcome })
const SettingsTool = Tool.make("settings", {
  success: Schema.Struct({ timeZone: Schema.String, hookSecretLength: Schema.Number })
})
const MineTool = Tool.make("mine_or_link", {
  description: "The caller's key token, or the error an agent shows: link it",
  success: Schema.Struct({ fingerprint: Schema.String }),
  failure: Schema.Union([Accounts.NotLinked, Accounts.NeedsReconnection, Accounts.AccountUnavailable])
})

const HookCall = Schema.Struct({
  hook: Schema.String, cause: Schema.String, name: Schema.String, owner: Schema.String,
  label: Schema.String, external_id: Schema.NullOr(Schema.String), token: Schema.String
})
const HooksTool = Tool.make("hooks", { success: Schema.Array(HookCall) })
const TicksTool = Tool.make("ticks", { success: Schema.Array(Schema.Number) })
const ElsewhereTool = Tool.make("http_elsewhere", { success: Schema.String })
const SecretTool = Tool.make("secret", {
  success: Schema.Struct({ ok: Schema.Boolean, length: Schema.optionalKey(Schema.Number), message: Schema.optionalKey(Schema.String) })
})

const PinnedTool = Tool.make("pinned_token", {
  parameters: Schema.Struct({ name: Schema.String, accountId: Schema.String }),
  success: Outcome
})

const Tools = Toolkit.make(TokenTool, AppTokenTool, OwnersTool, RejectTool, SettingsTool, MineTool, HooksTool, SecretTool, PinnedTool, TicksTool, ElsewhereTool)

const ToolsLive = Tools.toLayer(Effect.succeed({
  token: ({ name }) => describe(userAccount(name).mine),
  app_token: ({ name }) => describe((accounts.app as Record<string, Accounts.AppAccount>)[name]!),
  owners: ({ name }) =>
    Stream.runCollect(userAccount(name).all).pipe(
      Effect.map((all) => Array.from(all, (account) => ({ userId: account.userId ?? null, label: account.label ?? null }))),
      Effect.orDie
    ),
  reject: ({ name }) =>
    Effect.gen(function*() {
      const account = yield* userAccount(name).mine
      yield* account.reportRejected(yield* account.accessToken)
      return yield* describe(Effect.succeed(account))
    }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))),
  settings: () =>
    Effect.gen(function*() {
      return {
        timeZone: yield* Config.String("TIME_ZONE"),
        hookSecretLength: Redacted.value(yield* settings.HOOK_SECRET).length
      }
    }).pipe(Effect.orDie),
  hooks: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (id TEXT, hook TEXT, cause TEXT, name TEXT, owner TEXT, label TEXT, external_id TEXT, token TEXT, at INTEGER)\`
      return yield* sql<any>\`SELECT hook, cause, name, owner, label, external_id, token FROM hook_calls ORDER BY at\`
    }).pipe(Effect.orDie),
  http_elsewhere: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.key.mine
      return yield* account.http.get("https://elsewhere.example/").pipe(
        Effect.as("sent"),
        Effect.catch((error: any) => Effect.succeed(String(error.message)))
      )
    }).pipe(Effect.orDie),
  ticks: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS ticks (at INTEGER)\`
      const rows = yield* sql<{ at: number }>\`SELECT at FROM ticks ORDER BY at\`
      return rows.map((row) => row.at)
    }).pipe(Effect.orDie),
  secret: () =>
    Effect.match(settings.API_SECRET, {
      onFailure: (error) => ({ ok: false, message: String(error) }),
      onSuccess: (secret) => ({ ok: true, length: Redacted.value(secret).length })
    }),
  pinned_token: ({ name, accountId }) =>
    Effect.promise(() =>
      (env as any).EXECUTOR.accounts.token({ name, owner: { kind: "user", userId: "local" }, accountId }, { caller: null })
    ).pipe(
      Effect.flatMap((result: any) =>
        result.ok
          ? Effect.map(fingerprint(result.value.token), (value) => ({ ok: true, fingerprint: value }))
          : Effect.succeed({ ok: false, error: String(result.error.reason) })
      )
    ),
  mine_or_link: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.key.mine.pipe(Effect.orDie)
      return { fingerprint: yield* fingerprint(Redacted.value(yield* account.accessToken)) }
    })
}))

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "accounts-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

const Home = HttpRouter.add("GET", "/*", Effect.succeed(HttpServerResponse.html("<p>Accounts probe</p>")))

export const app = Layer.mergeAll(Mcp, Home${shape.hangingLinkHook === true ? ", Tick" : ""})
`;

const wakeBudgetSource = `
import { Accounts, Provider } from "apps"
import { Cron, Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { ClusterCron } from "effect/cluster"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Wake budget key", label: "API key" })

export const accounts = Accounts.declare({ user: { key: Key, spare: Key } })

export const hooks = Accounts.hooks(accounts, {
  onLink: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS linked (at INTEGER)\`
      yield* sql\`INSERT INTO linked VALUES (\${Date.now()})\`
    }).pipe(Effect.orDie)
})

const Fails = ClusterCron.make({
  name: "fails",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  execute: Effect.die("This job always fails")
})

const Hold = Tool.make("hold", {
  parameters: Schema.Struct({ ms: Schema.Number }),
  success: Schema.String
}).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Hold)
const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ hold: ({ ms }) => Effect.as(Effect.sleep(ms), "held") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "wake-budget",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

const Home = HttpRouter.add("GET", "/*", Effect.succeed(HttpServerResponse.text("wake budget")))

export const app = Layer.mergeAll(Home, Fails, Mcp)
`;

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "accounts-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});
const Connection = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Completed = Schema.Struct({ id: Schema.String });
const Outcome = Schema.Struct({
  ok: Schema.Boolean,
  fingerprint: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  error: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
const Owners = Schema.Array(
  Schema.Struct({ userId: Schema.NullOr(Schema.String), label: Schema.NullOr(Schema.String) }),
);
const SettingsRead = Schema.Struct({ timeZone: Schema.String, hookSecretLength: Schema.Number });
const Tagged = Schema.Struct({ _tag: Schema.String });
const called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ ok: Schema.Literal(true), value: schema }),
    }),
  });

const HookCalls = Schema.Array(
  Schema.Struct({
    hook: Schema.String,
    cause: Schema.String,
    name: Schema.String,
    owner: Schema.String,
    label: Schema.String,
    external_id: Schema.NullOr(Schema.String),
    token: Schema.String,
  }),
);
const Secret = Schema.Struct({
  ok: Schema.Boolean,
  length: Schema.optionalKey(Schema.Number),
  message: Schema.optionalKey(Schema.String),
});
const PageAccounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      owner: Schema.String,
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          label: Schema.String,
          state: Schema.String,
          check: Schema.NullOr(
            Schema.Struct({
              status: Schema.String,
              info: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
            }),
          ),
        }),
      ),
    }),
  ),
});
const PageSettings = Schema.Struct({
  settings: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      set: Schema.Boolean,
      value: Schema.NullOr(Schema.String),
    }),
  ),
});
const SettingCheck = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Struct({ status: Schema.String }),
});

const offHostSource = `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Metadata = Provider.apiKey({
  name: "Metadata service",
  label: "API key",
  hosts: ["169.254.169.254"]
})

const Everywhere = Provider.apiKey({ name: "Everywhere", label: "API key", hosts: ["*.com"] })

export const accounts = Accounts.declare({
  user: { metadata: Metadata, everywhere: Everywhere }
})

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ ping: () => Effect.succeed("pong") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "off-host",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const providersSource = `
import { Accounts } from "apps"
import { GitHub } from "apps/providers/github"
import { Gmail, GoogleCalendar } from "apps/providers/google"
import { Slack } from "apps/providers/slack"
import { OpenAI } from "apps/providers/openai"
import { Anthropic } from "apps/providers/anthropic"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const accounts = Accounts.declare({
  user: { github: GitHub, gmail: Gmail, googleCalendar: GoogleCalendar, slack: Slack, anthropic: Anthropic },
  app: { openai: OpenAI }
})

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ ping: () => Effect.succeed("pong") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "providers",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const todaysProviderIds = {
  github: "prv_acf5b11676e3d9560deddc4fbb0508bbc81f6873be4bf8b1b55d89327e238635",
  gmail: "prv_b570538340e0aac99cec141d53dc5258d2e8e4f929860ce795683d93172e18ff",
  googleCalendar: "prv_0af167f65698340b50870a052d73a117e62fb1de458c954206c05b99ee880b32",
  slack: "prv_332097ba3d781b4a83f9ac4aee1c7c27d64f40c47190ed8d6dd94df731e56a5f",
  openai: "prv_172d105ccd003723b202b2200320286309c76897936f1413eda3e55b089ef869",
  anthropic: "prv_15813b8671beed5b03d5c8809f8a4d074707fe02dfac21218dbaf472b6d1ec50",
} as const;

const eagerSource = `
import { Settings } from "apps"
import { Config, Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const settings = Settings.declare({ STRIPE_SECRET: Settings.secret("Stripe secret") })

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)

export const app = Layer.unwrap(
  Effect.gen(function*() {
    const secret = yield* Config.Redacted("STRIPE_SECRET")
    const length = Redacted.value(secret).length
    return McpServer.toolkit(Tools).pipe(
      Layer.provide(Tools.toLayer({ ping: () => Effect.succeed(\`pong with a secret of \${length} characters\`) })),
      Layer.provide(McpServer.layerHttpRequestScoped({
        name: "needs-setup",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28]
      }))
    )
  })
)
`;

const pages = "/dashboard/api/apps-host/apps";

const exampleFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve("packages/apps-next/example");
  const files: Array<{ path: string; content: string }> = [];
  const walk = (directory: string): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      for (const name of yield* fs.readDirectory(path.join(root, directory))) {
        const relative = directory === "" ? name : `${directory}/${name}`;
        if ((yield* fs.stat(path.join(root, relative))).type === "Directory") yield* walk(relative);
        else
          files.push({
            path: relative,
            content: yield* fs.readFileString(path.join(root, relative)),
          });
      }
    });
  yield* walk("");
  return files;
});

layer(TestLive, { excludeTestServices: true })("Local app accounts", (it) => {
  it.effect(
    scenarios.localAppsAccounts.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            browser = yield* Browser;
          const service = yield* fakeOAuthService;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (
            method: "GET" | "POST" | "PUT" | "DELETE",
            path: string,
            payload?: unknown,
          ) => session.send(method, path, payload, headers);
          const post = (path: string, payload: unknown) => send("POST", path, payload);
          const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
            Effect.gen(function* () {
              const deployed = yield* post("/v1/apps/deploy", { owner: "local", name, files });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const { app } = yield* body(Deployed, deployed);
              yield* Effect.addFinalizer(() =>
                send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
              );
              return app;
            });

          const app = yield* deploy("Accounts probe", [
            { path: "index.ts", content: appSource(service.origin, { secondKey: "user" }) },
            manifest,
          ]);
          const client = yield* mcp.connect(target.apiKey, "local-apps-accounts", {
            mode: "native",
          });
          const raw = (label: string, slug: string, name: string, input: unknown) =>
            Effect.gen(function* () {
              const result = yield* client.use(label, (client, signal) =>
                client.callTool(
                  {
                    name: "call",
                    arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${name}`, input } },
                  },
                  undefined,
                  { signal },
                ),
              );
              yield* evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent,
              );
              return result.structuredContent;
            });
          const toolOn =
            (slug: string) =>
            <A>(label: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
              Effect.flatMap(raw(label, slug, name, input), (content) =>
                Effect.map(
                  Schema.decodeUnknownEffect(called(schema))(content),
                  (decoded) => decoded.execution.value.value,
                ),
              );
          const tool = toolOn(app.slug);
          const eventually = <A>(
            read: Effect.Effect<A, unknown, never>,
            ready: (value: A) => boolean,
          ) =>
            read.pipe(
              Effect.flatMap((value) =>
                ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
            );
          const hookCalls = (label: string) => tool(label, "hooks", {}, HookCalls);
          const hookCall =
            (expected: Record<string, string | null>) => (calls: typeof HookCalls.Type) =>
              calls.some((call) =>
                Object.entries(expected).every(
                  ([key, value]) => (call as Record<string, unknown>)[key] === value,
                ),
              );

          const offHost = yield* post("/v1/apps/deploy", {
            owner: "local",
            name: "Off-host hosts",
            files: [
              { path: "index.ts", content: offHostSource },
              { ...manifest, content: manifest.content.replace("accounts-probe", "off-host") },
            ],
          });
          expect(offHost.status).toBe(422);
          const offHostRefusal = JSON.stringify(offHost.body);
          expect(offHostRefusal).toContain('\\"169.254.169.254\\" is an address, not a host name.');
          expect(offHostRefusal).toContain('\\"*.com\\" covers too much');

          const providers = yield* deploy("Providers", [
            { path: "index.ts", content: providersSource },
            { ...manifest, content: manifest.content.replace("accounts-probe", "providers") },
          ]);
          for (const [name, expected] of Object.entries(todaysProviderIds)) {
            const started = yield* post("/v1/account-connections", {
              owner: "local",
              target: { app: providers.id, requirement: name },
            });
            expect(started.status, JSON.stringify(started.body)).toBe(200);
            const connection = yield* body(
              Schema.Struct({ provider: Schema.Struct({ id: Schema.String }) }),
              started,
            );
            expect(connection.provider.id, `${name}'s provider id`).toBe(expected);
          }

          const unlinked = yield* tool("Token before linking", "token", { name: "key" }, Outcome);
          expect(unlinked).toMatchObject({ ok: false, error: "NotLinked" });
          expect(unlinked.url).toContain(`/apps/${app.id}`);

          const link = (
            appId: string,
            requirement: string,
            scope: "user" | "app",
            account?: string,
          ) =>
            Effect.flatMap(
              post("/v1/account-connections", {
                owner: "local",
                target: { app: appId, requirement, scope },
                ...(account === undefined ? {} : { account }),
              }),
              (response) => body(Connection, response),
            );
          const submit = (connection: string, value: string, label: string) =>
            post("/v1/account-connections/submit", {
              connection,
              owner: "local",
              method: "key",
              label,
              fields: { api_key: value },
            });

          const keyConnection = yield* link(app.id, "key", "user");
          const submitted = yield* submit(keyConnection.id, "first-key-value", "Work");
          expect(submitted.status).toBe(200);
          const keyAccount = (yield* body(Completed, submitted)).id;
          expect(
            yield* tool("Token after linking", "token", { name: "key" }, Outcome),
          ).toMatchObject({
            ok: true,
            fingerprint: fingerprint("first-key-value"),
            expiresAt: null,
          });
          expect(yield* tool("Owners", "owners", { name: "key" }, Owners)).toEqual([
            { userId: "local", label: "Work" },
          ]);
          yield* eventually(
            hookCalls("Link hook ran"),
            hookCall({
              hook: "link",
              cause: "link",
              name: "key",
              owner: "local",
              label: "Work",
              token: fingerprint("first-key-value"),
            }),
          );

          expect(
            yield* tool("App token before linking", "app_token", { name: "shared" }, Outcome),
          ).toMatchObject({ ok: false, error: "NotLinked" });
          const sharedConnection = yield* link(app.id, "shared", "app");
          expect((yield* submit(sharedConnection.id, "shared-value", "Team")).status).toBe(200);
          expect(yield* tool("App token", "app_token", { name: "shared" }, Outcome)).toMatchObject({
            ok: true,
            fingerprint: fingerprint("shared-value"),
          });
          const unlinking = yield* send("DELETE", `${pages}/${app.id}/accounts/shared/link`);
          expect(unlinking.status, JSON.stringify(unlinking.body)).toBe(200);
          yield* eventually(
            hookCalls("Unlink hook ran with the account still working"),
            hookCall({
              hook: "unlink",
              cause: "unlink",
              name: "shared",
              owner: "app",
              token: fingerprint("shared-value"),
            }),
          );
          yield* eventually(
            tool("App token after unlinking", "app_token", { name: "shared" }, Outcome),
            (outcome) => outcome.error === "NotLinked",
          );

          const rejectedKey = yield* tool("Reject an API key", "reject", { name: "key" }, Outcome);
          expect(rejectedKey).toMatchObject({ ok: false, error: "NeedsReconnection" });
          const reconnect = yield* link(app.id, "key", "user", keyAccount);
          expect((yield* submit(reconnect.id, "second-key-value", "Work")).status).toBe(200);
          expect(
            yield* tool("Token after reconnecting", "token", { name: "key" }, Outcome),
          ).toMatchObject({ ok: true, fingerprint: fingerprint("second-key-value") });

          const replacement = yield* link(app.id, "key", "user");
          const replaced = yield* submit(replacement.id, "replacement-key-value", "Personal");
          expect(replaced.status).toBe(200);
          const replacementAccount = (yield* body(Completed, replaced)).id;
          yield* eventually(
            hookCalls("The replaced account's unlink hook ran with it still working"),
            hookCall({
              hook: "unlink",
              cause: "unlink",
              name: "key",
              token: fingerprint("second-key-value"),
            }),
          );
          expect(
            yield* tool(
              "The replaced account by its id",
              "pinned_token",
              { name: "key", accountId: keyAccount },
              Outcome,
            ),
          ).toMatchObject({ ok: false, error: "NotLinked" });
          expect(
            yield* tool("Token after replacing", "token", { name: "key" }, Outcome),
          ).toMatchObject({
            ok: true,
            fingerprint: fingerprint("replacement-key-value"),
          });

          const oauthConnection = yield* link(app.id, "oauth", "user");
          const started = yield* body(
            Started,
            yield* post("/v1/account-connections/oauth/start", {
              connection: oauthConnection.id,
              owner: "local",
              method: "oauth",
              redirectUri: `${target.metadata.origin}/api/oauth/callback`,
            }),
          );
          const completed = yield* post("/v1/account-connections/oauth/complete", {
            connection: oauthConnection.id,
            owner: "local",
            callbackUrl: yield* service.approve(started.authorizationUrl),
          });
          expect(completed.status).toBe(200);
          const oauthAccount = (yield* body(Completed, completed)).id;
          const first = yield* tool("OAuth token", "token", { name: "oauth" }, Outcome);
          expect(first).toMatchObject({
            ok: true,
            fingerprint: fingerprint("fake-access-2"),
            expiresAt: null,
          });
          expect(yield* service.refreshes).toBe(1);
          yield* eventually(
            hookCalls("The link hook knows who the account is"),
            hookCall({ hook: "link", cause: "link", name: "oauth", external_id: "user-42" }),
          );
          const page = yield* body(PageAccounts, yield* send("GET", `${pages}/${app.id}/accounts`));
          yield* evidence.json("accounts-page.json", page);
          expect(
            page.accounts.find((entry) => entry.name === "oauth")?.links[0]?.check,
          ).toMatchObject({
            status: "ok",
            info: { externalId: "user-42", username: "fake-person" },
          });

          const checked = yield* send("POST", `${pages}/${app.id}/accounts/oauth/check`, {
            account: oauthAccount,
          });
          expect(checked.status, JSON.stringify(checked.body)).toBe(200);
          expect(checked.body).toMatchObject({
            status: "ok",
            info: { externalId: "user-42", username: "fake-person" },
          });
          yield* service.profileAnswers(403);
          const forbidden = yield* send("POST", `${pages}/${app.id}/accounts/oauth/check`, {
            account: oauthAccount,
          });
          expect(forbidden.body).toMatchObject({
            status: "failed",
            kind: "rejected",
            message: "The service answered 403.",
          });
          expect(
            yield* tool(
              "A check the service refused for another reason is not a refused account",
              "token",
              { name: "oauth" },
              Outcome,
            ),
          ).toMatchObject({ ok: true, fingerprint: fingerprint("fake-access-2") });
          expect(yield* service.refreshes).toBe(1);
          yield* service.profileAnswers(401);
          const unauthorized = yield* send("POST", `${pages}/${app.id}/accounts/oauth/check`, {
            account: oauthAccount,
          });
          expect(unauthorized.body).toMatchObject({
            status: "failed",
            kind: "unauthorized",
            message: "The service answered 401.",
          });
          expect(
            yield* tool(
              "A check the service refuses as unauthorized asks for reconnecting",
              "token",
              { name: "oauth" },
              Outcome,
            ),
          ).toMatchObject({ ok: false, error: "NeedsReconnection" });
          const refreshedByCheck = yield* service.refreshes;
          expect(
            yield* tool(
              "account.http stays on the provider's hosts",
              "http_elsewhere",
              {},
              Schema.String,
            ),
          ).toContain("elsewhere.example is not one of the hosts key's provider declares");
          yield* service.profileAnswers(200);
          const recovered = yield* send("POST", `${pages}/${app.id}/accounts/oauth/check`, {
            account: oauthAccount,
          });
          expect(recovered.body, "a check that passes again clears the refusal").toMatchObject({
            status: "ok",
          });
          expect(
            yield* tool(
              "The account works again after a passing check",
              "token",
              { name: "oauth" },
              Outcome,
            ),
          ).toMatchObject({ ok: true });
          const started2 = yield* send("POST", `${pages}/${app.id}/accounts/key/connections`, {});
          expect(started2.status, JSON.stringify(started2.body)).toBe(200);
          expect(started2.body).toMatchObject({ scope: "user" });
          expect(yield* service.refreshes).toBe(refreshedByCheck);

          const other = yield* deploy("Accounts probe two", [
            {
              path: "index.ts",
              content: appSource(service.origin, { secondKey: "user", hangingLinkHook: true }),
            },
            manifest,
          ]);
          const linkedAt = Date.now();
          const linkedOther = yield* send("PUT", `${pages}/${other.id}/accounts/oauth/link`, {
            account: oauthAccount,
          });
          expect(linkedOther.status, JSON.stringify(linkedOther.body)).toBe(200);
          const otherTool = toolOn(other.slug);

          const slow = yield* deploy("Accounts probe three", [
            {
              path: "index.ts",
              content: appSource(service.origin, { secondKey: "user", slowLinkHook: true }),
            },
            manifest,
          ]);
          const slowTool = toolOn(slow.slug);
          const linkedSlow = yield* send("PUT", `${pages}/${slow.id}/accounts/key/link`, {
            account: replacementAccount,
          });
          expect(linkedSlow.status, JSON.stringify(linkedSlow.body)).toBe(200);
          yield* eventually(
            slowTool("A slow link hook has started", "hooks", {}, HookCalls),
            (calls) => calls.some((call) => call.hook === "link-started"),
          );
          const restarted = yield* send("PUT", `${pages}/${slow.id}/settings/TIME_ZONE`, {
            value: "Europe/London",
          });
          expect(restarted.status, JSON.stringify(restarted.body)).toBe(200);

          yield* Effect.sleep("31 seconds");
          const slowCalls = yield* slowTool(
            "The slow link hook finished though the app restarted meanwhile",
            "hooks",
            {},
            HookCalls,
          );
          expect(slowCalls.map((call) => call.hook)).toEqual(["link-started", "link"]);
          const slowHookRows = yield* body(
            Schema.Struct({
              calls: Schema.Array(
                Schema.Struct({
                  name: Schema.NullOr(Schema.String),
                  outcome: Schema.String,
                  trace: Schema.NullOr(Schema.String),
                }),
              ),
            }),
            yield* send("GET", `/api/apps/${slow.id}/records/calls?kind=hook`),
          );
          yield* evidence.json("slow-link-hook-calls.json", slowHookRows);
          expect(slowHookRows.calls.map(({ name, outcome }) => ({ name, outcome }))).toEqual([
            { name: "linked:key", outcome: "ok" },
          ]);
          const hookTrace = slowHookRows.calls[0]?.trace ?? null;
          expect(hookTrace, "the hook's row names its trace").toMatch(/^[0-9a-f]{32}$/u);
          const hookSpans = yield* body(
            Schema.Struct({ spans: Schema.Array(Schema.Struct({ name: Schema.String })) }),
            yield* send("GET", `/api/apps/${slow.id}/records/traces/${hookTrace}`),
          ).pipe(
            Effect.flatMap((found) =>
              found.spans.some((span) => span.name === "account linked key")
                ? Effect.succeed(found)
                : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 30 }),
          );
          yield* evidence.json("slow-link-hook-trace.json", hookSpans);

          const ticks = yield* otherTool(
            "The app's schedule runs while its link hook hangs",
            "ticks",
            {},
            Schema.Array(Schema.Number),
          );
          expect(
            ticks.filter((at) => at > linkedAt + 5_000 && at < linkedAt + 25_000).length,
            JSON.stringify(ticks.map((at) => at - linkedAt)),
          ).toBeGreaterThanOrEqual(5);
          const hookCallsOfOther = yield* send(
            "GET",
            `/api/apps/${other.id}/records/calls?kind=hook`,
          ).pipe(
            Effect.flatMap((response) =>
              body(
                Schema.Struct({
                  calls: Schema.Array(
                    Schema.Struct({ name: Schema.NullOr(Schema.String), outcome: Schema.String }),
                  ),
                }),
                response,
              ),
            ),
            Effect.flatMap((page) =>
              page.calls.some((call) => call.name === "linked:oauth")
                ? Effect.succeed(page)
                : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
          );
          yield* evidence.json("hanging-link-hook-call.json", hookCallsOfOther);
          expect(hookCallsOfOther.calls).toContainEqual({
            name: "linked:oauth",
            outcome: "crashed",
          });
          const renewed = yield* tool(
            "Reject an OAuth token",
            "reject",
            { name: "oauth" },
            Outcome,
          );
          expect(renewed).toMatchObject({
            ok: true,
            fingerprint: fingerprint(`fake-access-${refreshedByCheck + 2}`),
          });
          expect(yield* service.refreshes).toBe(refreshedByCheck + 1);
          const deferred = yield* otherTool(
            "Another app rejects the renewed token moments later",
            "reject",
            { name: "oauth" },
            Outcome,
          );
          expect(deferred).toMatchObject({ ok: false, error: "AccountUnavailable" });
          expect(yield* service.refreshes).toBe(refreshedByCheck + 1);
          expect(
            yield* otherTool(
              "That app still holds the account",
              "token",
              { name: "oauth" },
              Outcome,
            ),
          ).toMatchObject({
            ok: true,
            fingerprint: fingerprint(`fake-access-${refreshedByCheck + 2}`),
          });
          const refused = yield* tool(
            "Reject the renewed token",
            "reject",
            { name: "oauth" },
            Outcome,
          );
          expect(refused).toMatchObject({ ok: false, error: "NeedsReconnection" });
          expect(yield* service.refreshes).toBe(refreshedByCheck + 1);

          expect(yield* tool("Settings", "settings", {}, SettingsRead)).toEqual({
            timeZone: "UTC",
            hookSecretLength: 43,
          });
          const listed = yield* body(
            PageSettings,
            yield* send("GET", `${pages}/${app.id}/settings`),
          );
          expect(
            listed.settings.map(({ name, kind, set, value }) => ({ name, kind, set, value })),
          ).toEqual([
            { name: "TIME_ZONE", kind: "text", set: false, value: null },
            { name: "HOOK_SECRET", kind: "generated", set: true, value: null },
            { name: "API_SECRET", kind: "secret", set: false, value: null },
          ]);
          const missing = yield* tool("A secret nobody pasted yet", "secret", {}, Secret);
          expect(missing.ok).toBe(false);
          expect(missing.message).toContain("API_SECRET");
          expect(missing.message).toContain(`/apps/${app.id}`);
          const pasted = yield* send("PUT", `${pages}/${app.id}/settings/API_SECRET`, {
            value: "pasted-value",
          });
          expect(pasted.status, JSON.stringify(pasted.body)).toBe(200);
          yield* eventually(tool("The pasted secret", "secret", {}, Secret), (read) => read.ok);
          expect(yield* tool("The pasted secret again", "secret", {}, Secret)).toEqual({
            ok: true,
            length: 12,
          });
          expect(
            yield* body(
              SettingCheck,
              yield* send("POST", `${pages}/${app.id}/settings/TIME_ZONE/check`, {}),
            ),
          ).toMatchObject({ ok: true, value: { status: "ok" } });

          const pending = yield* link(app.id, "second", "user");
          const redeployed = yield* post("/v1/apps/deploy", {
            owner: "local",
            app: app.id,
            files: [
              {
                path: "index.ts",
                content: appSource(service.origin, { secondKey: "app", apiSecretAsText: true }),
              },
              manifest,
            ],
          });
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          const changed = yield* submit(pending.id, "third-key-value", "Late");
          expect(changed.status).toBe(409);
          expect((yield* body(Tagged, changed))._tag).toBe("AccountConnectionTargetChanged");
          const relisted = yield* body(
            PageSettings,
            yield* send("GET", `${pages}/${app.id}/settings`),
          );
          expect(relisted.settings.find((setting) => setting.name === "API_SECRET")).toMatchObject({
            kind: "text",
            set: true,
            value: null,
          });
          yield* eventually(
            hookCalls("A deploy offers linked accounts to the link hook again"),
            hookCall({ hook: "link", cause: "deploy", name: "key", label: "Personal" }),
          );

          const removed = yield* send("DELETE", `/v1/accounts/${replacementAccount}?owner=local`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const afterRemoval = yield* hookCalls("Removing an account runs its unlink hook first");
          expect(
            hookCall({
              hook: "unlink",
              cause: "removed",
              name: "key",
              token: fingerprint("replacement-key-value"),
            })(afterRemoval),
          ).toBe(true);
          expect(
            yield* tool("Token after removal", "token", { name: "key" }, Outcome),
          ).toMatchObject({
            ok: false,
            error: "NotLinked",
          });

          const port = new URL(target.metadata.origin).port;
          const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;
          const pairing = yield* body(
            Schema.Struct({ url: Schema.String }),
            yield* post("/auth/pair", undefined),
          );
          yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
          yield* browser.use("Pairing finished", (page) =>
            page.getByRole("heading", { name: /^Apps/u }).waitFor(),
          );
          const appCookies = yield* browser.use("Not signed in on the app's own address", (page) =>
            page.context().cookies(appOrigin),
          );
          expect(appCookies).toEqual([]);
          yield* browser.use(
            "Link an account from the app's own address while signed out",
            (page) =>
              page.goto(
                `${appOrigin}/_executor/accounts/link?name=key&return=%2Fdone%3Ffrom%3Dlink`,
              ),
          );
          yield* browser.use("Executor's connect page opens", (page) =>
            page.waitForURL(/\/account-connect\/con_/u),
          );
          const connectUrl = String(
            yield* browser.use("Read the connection", (page) => Promise.resolve(page.url())),
          );
          const fromPage = /\/account-connect\/(con_[^#?]+)/u.exec(connectUrl)?.[1];
          expect(fromPage).toBeDefined();
          expect(
            (yield* submit(decodeURIComponent(fromPage ?? ""), "page-key-value", "From the page"))
              .status,
          ).toBe(200);
          const connectToken = new URL(connectUrl).hash.replace(/^#token=/u, "");
          const returnPath = `/dashboard/api/apps-host/connections/${fromPage}/return`;
          const ReturnAnswer = Schema.Struct({ url: Schema.NullOr(Schema.String) });
          expect(
            yield* body(ReturnAnswer, yield* send("POST", returnPath, { token: "00".repeat(32) })),
          ).toEqual({ url: null });
          expect((yield* send("GET", returnPath)).status).toBe(404);
          yield* browser.use("The connect page sends the person back to the app", (page) =>
            page.reload(),
          );
          yield* browser.use("Back on the app's own address", (page) =>
            page.waitForURL(`${appOrigin}/done?from=link`),
          );
          expect(
            yield* tool("Token linked from the page", "token", { name: "key" }, Outcome),
          ).toMatchObject({
            ok: true,
            fingerprint: fingerprint("page-key-value"),
          });
          expect(
            yield* body(ReturnAnswer, yield* send("POST", returnPath, { token: connectToken })),
          ).toEqual({ url: null });
          const scripted = yield* browser.use(
            "A script on the app's page cannot start a link",
            (page) =>
              page.evaluate(
                (path) =>
                  fetch(path, { credentials: "include" }).then((response) => response.status),
                "/_executor/accounts/link?name=key",
              ),
          );
          expect(scripted).toBe(403);
          const linkPage = `${appOrigin}/_executor/accounts/link?name=key&return=%2Fdone`;
          yield* browser.use("The app's own page", (page) => page.goto(`${appOrigin}/`));
          yield* browser.use("The app's own page starts a link", (page) =>
            page
              .evaluate((href) => {
                window.location.href = href;
              }, linkPage)
              .then(() => page.waitForURL(/\/account-connect\/con_/u)),
          );
          const otherOrigin = `http://${other.id.replace(/^app_/u, "app-")}.localhost:${port}`;
          yield* browser.use("Another app's page", (page) => page.goto(`${otherOrigin}/`));
          yield* browser.use("Signed in on the other app's address", (page) =>
            page.waitForURL(new RegExp(`^${otherOrigin.replaceAll(".", "\\.")}/`, "u")),
          );
          yield* browser.use("Another app's page tries to start this app's link", (page) =>
            page.evaluate((href) => {
              window.location.href = href;
            }, linkPage),
          );
          yield* browser.use("It is refused", (page) =>
            page.getByText("not from another app or site").waitFor(),
          );
          yield* browser.use("A return address elsewhere is refused", (page) =>
            page.goto(
              `${appOrigin}/_executor/accounts/link?name=key&return=${encodeURIComponent("https://elsewhere.example/steal")}`,
            ),
          );
          yield* browser.use("The refusal says why", (page) =>
            page
              .getByText(
                "The return address must be a path on this app's own address, outside /_executor/.",
              )
              .waitFor(),
          );
          for (const [label, asked] of [
            ["another host as //host", "//elsewhere.example/steal"],
            ["a full URL, even on the app's own address", `${appOrigin}/done`],
          ] as const) {
            yield* browser.use(`A return address given as ${label} is refused`, (page) =>
              page.goto(
                `${appOrigin}/_executor/accounts/link?name=key&return=${encodeURIComponent(asked)}`,
              ),
            );
            yield* browser.use(`The refusal of ${label} says why`, (page) =>
              page
                .getByText(
                  "The return address must be a path on this app's own address, outside /_executor/.",
                )
                .waitFor(),
            );
          }
          yield* browser.use("A return address back to the link page is refused", (page) =>
            page.goto(
              `${appOrigin}/_executor/accounts/link?name=key&return=${encodeURIComponent("/_executor/accounts/link?name=key")}`,
            ),
          );
          yield* browser.use("The loop is refused for the same reason", (page) =>
            page
              .getByText(
                "The return address must be a path on this app's own address, outside /_executor/.",
              )
              .waitFor(),
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(scenarios.localAppsAccountsModelAndSecrets.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const post = (path: string, payload: unknown) => send("POST", path, payload);
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const deployed = yield* post("/v1/apps/deploy", { owner: "local", name, files });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const { app } = yield* body(Deployed, deployed);
            yield* Effect.addFinalizer(() =>
              send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
            );
            return app;
          });
        const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-model", {
          mode: "native",
        });
        const raw = (label: string, slug: string, name: string, input: unknown) =>
          Effect.gen(function* () {
            const result = yield* client.use(label, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${name}`, input } },
                },
                undefined,
                { signal },
              ),
            );
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return result.structuredContent;
          });
        const toolOn =
          (slug: string) =>
          <A>(label: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
            Effect.flatMap(raw(label, slug, name, input), (content) =>
              Effect.map(
                Schema.decodeUnknownEffect(called(schema))(content),
                (decoded) => decoded.execution.value.value,
              ),
            );
        const eventually = <A>(
          read: Effect.Effect<A, unknown, never>,
          ready: (value: A) => boolean,
        ) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
        const link = (appId: string, requirement: string, scope: "user" | "app") =>
          Effect.flatMap(
            post("/v1/account-connections", {
              owner: "local",
              target: { app: appId, requirement, scope },
            }),
            (response) => body(Connection, response),
          );

        const notes = yield* deploy("Notes with a model", [
          ...(yield* exampleFiles).map((file) =>
            file.path === "index.ts"
              ? {
                  ...file,
                  content: file.content.replace(
                    'from "apps/providers/openai"',
                    'from "./openai-at-the-fake.ts"',
                  ),
                }
              : file,
          ),
          {
            path: "openai-at-the-fake.ts",
            content: `import { Provider } from "apps"
import { Effect } from "effect"
import { OpenAI as Real } from "apps/providers/openai"
export { signedIn } from "apps/providers/openai"
export const OpenAI = Provider.make({
  ...Real.description,
  hosts: [${JSON.stringify(new URL(service.origin).host)}],
  check: ${checkSource(`${service.origin}/v1/models`, {})}
})
`,
          },
        ]);
        const modelConnection = yield* link(notes.id, "openai", "app");
        const modelLinked = yield* post("/v1/account-connections/submit", {
          connection: modelConnection.id,
          owner: "local",
          method: "apiKey",
          label: "Team model",
          fields: { token: "model-api-key" },
        });
        expect(modelLinked.status, JSON.stringify(modelLinked.body)).toBe(200);
        const pointed = yield* send("PUT", `${pages}/${notes.id}/settings/OPENAI_API_URL`, {
          value: `${service.origin}/v1`,
        });
        expect(pointed.status, JSON.stringify(pointed.body)).toBe(200);
        const notesTool = toolOn(notes.slug);
        const summary = yield* eventually(
          notesTool(
            "A tool asks the app's model",
            "summarize",
            { text: "the quarterly numbers" },
            Schema.String,
          ),
          (text) => text.startsWith("summary of:"),
        );
        expect(summary).toContain("the quarterly numbers");
        yield* notesTool(
          "A workflow step asks the app's model",
          "queue_summary",
          { id: "s1", text: "the weekly digest" },
          Schema.Struct({ executionId: Schema.String }),
        );
        const calls = yield* service.modelCalls.pipe(
          Effect.flatMap((calls) =>
            calls.some((call) => call.body.includes("the weekly digest"))
              ? Effect.succeed(calls)
              : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
        );
        expect(
          calls.every((call) => call.authorization === "Bearer model-api-key"),
          "every model call carries the account's key",
        ).toBe(true);
        expect(yield* service.modelProfileChecks).toContain("Bearer model-api-key");
        const modelAccount = (yield* body(Completed, modelLinked)).id;
        const usedBy = yield* body(
          Schema.Struct({
            uses: Schema.Array(
              Schema.Struct({
                app: Schema.String,
                appName: Schema.String,
                claimedCaller: Schema.NullOr(Schema.String),
                hostCaller: Schema.NullOr(Schema.String),
                uses: Schema.Number,
              }),
            ),
          }),
          yield* send("GET", `/dashboard/api/apps-host/accounts/${modelAccount}/uses`),
        );
        yield* evidence.json("model-account-uses.json", usedBy);
        expect(usedBy.uses.every((use) => use.app === notes.id)).toBe(true);
        expect(usedBy.uses).toContainEqual(
          expect.objectContaining({
            app: notes.id,
            appName: "Notes with a model",
            claimedCaller: "local",
            hostCaller: "local",
          }),
        );
        expect(usedBy.uses).toContainEqual(
          expect.objectContaining({ app: notes.id, claimedCaller: null, hostCaller: null }),
        );

        const waiting = yield* deploy("Needs a secret to start", [
          { path: "index.ts", content: eagerSource },
          { ...manifest, content: manifest.content.replace("accounts-probe", "needs-a-secret") },
        ]);
        const notStarted = JSON.stringify(
          yield* raw("An app waiting for its secret", waiting.slug, "ping", {}),
        );
        expect(notStarted).toContain("STRIPE_SECRET");
        const waitingSettings = yield* body(
          PageSettings,
          yield* send("GET", `${pages}/${waiting.id}/settings`),
        );
        expect(
          waitingSettings.settings.map(({ name, kind, set }) => ({ name, kind, set })),
        ).toEqual([{ name: "STRIPE_SECRET", kind: "secret", set: false }]);
        const filled = yield* send("PUT", `${pages}/${waiting.id}/settings/STRIPE_SECRET`, {
          value: "sk_test_value",
        });
        expect(filled.status, JSON.stringify(filled.body)).toBe(200);
        expect(
          yield* eventually(
            toolOn(waiting.slug)(
              "The app starts once its secret is set",
              "ping",
              {},
              Schema.String,
            ),
            (answer) => answer.startsWith("pong"),
          ),
        ).toBe("pong with a secret of 13 characters");
        const toolsListed = JSON.stringify(
          yield* client.use("Its tools are listed", (client, signal) =>
            client.callTool(
              { name: "search", arguments: { namespace: waiting.slug, query: "" } },
              undefined,
              { signal },
            ),
          ),
        );
        expect(toolsListed).toContain(".ping");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAccountsWakeBudget.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Wake budget",
          files: [
            { path: "index.ts", content: wakeBudgetSource },
            { ...manifest, content: manifest.content.replace("accounts-probe", "wake-budget") },
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
        const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-wake-budget");
        const Calls = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({
              kind: Schema.String,
              name: Schema.NullOr(Schema.String),
              via: Schema.NullOr(Schema.String),
              outcome: Schema.String,
              startedAt: Schema.String,
              reasons: Schema.NullOr(Schema.Array(Schema.String)),
            }),
          ),
        });
        const calls = (query: string) =>
          Effect.flatMap(
            send("GET", `/api/apps/${app.id}/records/calls?${query}&limit=200`),
            (reply) => body(Calls, reply),
          ).pipe(Effect.map((page) => page.calls));
        yield* calls("kind=wake&outcome=refused").pipe(
          Effect.flatMap((rows) =>
            rows.length > 0 ? Effect.succeed(rows) : Effect.fail("none yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
        );
        const linkAndDeliver = (requirement: string, label: string, delivered: number) =>
          Effect.gen(function* () {
            const refusedBefore = yield* calls("kind=wake&outcome=refused");
            const wokenBefore = yield* calls("kind=wake&outcome=ok");
            const linkedAt = Date.now();
            const connection = yield* body(
              Connection,
              yield* send("POST", "/v1/account-connections", {
                owner: "local",
                target: { app: app.id, requirement, scope: "user" },
              }),
            );
            const submitted = yield* send("POST", "/v1/account-connections/submit", {
              connection: connection.id,
              owner: "local",
              method: "key",
              label,
              fields: { api_key: `${requirement}-wake-budget-key` },
            });
            expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
            const dueBy = Date.now();
            const hooks = yield* calls("kind=hook").pipe(
              Effect.flatMap((rows) =>
                rows.filter((row) => row.outcome === "ok").length >= delivered
                  ? Effect.succeed(rows)
                  : Effect.fail("not yet" as const),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 120 }),
            );
            const deliveredAfterMs = Date.now() - linkedAt;
            const refusedAfter = yield* calls("kind=wake&outcome=refused");
            const wokenAfter = yield* calls("kind=wake&outcome=ok");
            yield* evidence.json(`wake-budget-${requirement}.json`, {
              deliveredAfterMs,
              hooks,
              dueBy,
              refusedBefore: refusedBefore.map((row) => row.startedAt),
              refusedAfter: refusedAfter.map((row) => row.startedAt),
              wokenBefore: wokenBefore.map((row) => ({
                at: row.startedAt,
                via: row.via,
                reasons: row.reasons,
              })),
              wokenAfter: wokenAfter.map((row) => ({
                at: row.startedAt,
                via: row.via,
                reasons: row.reasons,
              })),
            });
            expect(hooks.filter((row) => row.outcome === "ok")).toHaveLength(delivered);
            const deliveredAt = Math.max(
              ...hooks
                .filter((row) => row.outcome === "ok")
                .map((row) => Date.parse(row.startedAt)),
            );
            const between = wokenAfter.filter((row) => {
              const at = Date.parse(row.startedAt);
              return at > dueBy && at < deliveredAt;
            });
            yield* evidence.json(`wake-budget-${requirement}-between.json`, {
              inFlight: between
                .filter((row) => !(row.reasons ?? []).includes("due"))
                .map((row) => ({ at: row.startedAt, via: row.via, reasons: row.reasons })),
            });
            expect(
              between
                .filter((row) => row.reasons === null || row.reasons.includes("due"))
                .map((row) => ({ at: row.startedAt, via: row.via, reasons: row.reasons })),
              "while the hour's wakes are spent, no wake for newly due work starts between the hook being due and its delivery; only work already in flight (a retry, a pending message) may continue",
            ).toEqual([]);
            const seenRefusals = new Set(refusedBefore.map((row) => row.startedAt));
            const timeline = [
              ...wokenAfter.map((row) => ({ at: Date.parse(row.startedAt), refused: false })),
              ...refusedAfter.map((row) => ({ at: Date.parse(row.startedAt), refused: true })),
            ].sort((a, b) => a.at - b.at || Number(a.refused) - Number(b.refused));
            for (const row of refusedAfter) {
              if (seenRefusals.has(row.startedAt)) continue;
              const at = Date.parse(row.startedAt);
              const index = timeline.findIndex((entry) => entry.refused && entry.at === at);
              expect(
                index > 0 && timeline[index - 1]?.refused === false,
                "a refusal while the hook was delivered is the budget's own, the app's next due work after a spaced wake, never a second refusal in one hold",
              ).toBe(true);
            }
            const wakeTimes = wokenAfter
              .filter((row) => row.via === "alarm")
              .map((row) => Date.parse(row.startedAt))
              .sort((a, b) => a - b);
            const earlier = new Set(
              wokenBefore
                .filter((row) => row.via === "alarm")
                .map((row) => Date.parse(row.startedAt)),
            );
            for (const [index, at] of wakeTimes.entries()) {
              if (earlier.has(at)) continue;
              expect(
                at - (wakeTimes[index - 1] ?? Number.NEGATIVE_INFINITY),
                "a counted wake (via alarm) while the hook was delivered is the budget's spaced wake, not one the hook caused; uncounted rechecks are not spaced",
              ).toBeGreaterThanOrEqual(wakeSpacingMs);
            }
          });

        yield* Effect.sleep("3 seconds");
        yield* linkAndDeliver("key", "While idle", 1);

        const holding = yield* client
          .use("Keep the app awake", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].hold`, input: { ms: 30_000 } },
                },
              },
              undefined,
              { signal, timeout: 60_000 },
            ),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.sleep("2 seconds");
        yield* linkAndDeliver("spare", "While awake", 2);
        yield* Fiber.interrupt(holding);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAccountsRemovalOrder.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const today = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Today's format, same service",
          files: [
            {
              path: "index.ts",
              content: `
import { defineApp, defineProvider, secrets, object, string, router } from "apps";
const service = defineProvider({ name: "Shared fixture service", auth: {
  key: secrets({ label: "API key", fields: object({ token: string() }) })
} });
export default defineApp({ app: { accounts: { service } } }, async () => ({ tools: router({}) }));
`,
            },
            appsManifest,
          ],
        });
        expect(today.status, JSON.stringify(today.body)).toBe(200);
        const todayApp = yield* body(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
          today,
        );
        yield* Effect.addFinalizer(() =>
          send("DELETE", `/v1/apps/${todayApp.app.id}`).pipe(Effect.orDie),
        );
        const account = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* send(
            "POST",
            `/dashboard/api/apps/${todayApp.app.id}/accounts/app/service/connections`,
            { method: "key", fields: { token: "shared-service-token" } },
          ),
        );
        const providers = yield* body(
          Schema.Array(Schema.Struct({ id: Schema.String, definition: Schema.Unknown })),
          yield* send("GET", "/v1/providers?owner=local"),
        );
        const definition = providers.find(
          (provider) =>
            (provider.definition as { readonly name?: unknown }).name === "Shared fixture service",
        )?.definition;
        expect(definition).toBeDefined();
        const newFormat = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "New format, same service",
          files: [
            {
              path: "index.ts",
              content: `
import { Accounts, Provider } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const Service = Provider.make(${JSON.stringify(definition)} as any)

export const accounts = Accounts.declare({ user: { service: Service } })

export const hooks = Accounts.hooks(accounts, {
  onUnlink: (event) =>
    Effect.promise(() => fetch(${JSON.stringify(service.origin)} + "/heard?hook=unlink&name=" + event.account.name + "&cause=" + event.cause))
})

export const app = Layer.mergeAll(HttpRouter.add("GET", "/*", Effect.succeed(HttpServerResponse.text("same service"))))
`,
            },
            { ...manifest, content: manifest.content.replace("accounts-probe", "same-service") },
          ],
        });
        expect(newFormat.status, JSON.stringify(newFormat.body)).toBe(200);
        const newApp = (yield* body(Deployed, newFormat)).app;
        yield* Effect.addFinalizer(() =>
          send("DELETE", `/v1/apps/${newApp.id}`).pipe(Effect.orDie),
        );
        const pages = "/dashboard/api/apps-host/apps";
        const linked = yield* send("PUT", `${pages}/${newApp.id}/accounts/service/link`, {
          account: account.id,
        });
        expect(linked.status, JSON.stringify(linked.body)).toBe(200);
        const removed = yield* send("DELETE", `/v1/accounts/${account.id}?owner=local`);
        const Links = Schema.Struct({
          accounts: Schema.Array(
            Schema.Struct({
              name: Schema.String,
              links: Schema.Array(Schema.Struct({ account: Schema.String, state: Schema.String })),
            }),
          ),
        });
        const after = yield* body(Links, yield* send("GET", `${pages}/${newApp.id}/accounts`));
        const still = yield* send("GET", `/v1/accounts/${account.id}?owner=local`);
        yield* evidence.json("refused-removal.json", {
          removed: { status: removed.status, body: removed.body },
          links: after,
          heard: yield* service.heard,
        });
        expect(removed.status, JSON.stringify(removed.body)).not.toBe(200);
        expect(still.status, JSON.stringify(still.body)).toBe(200);
        expect(after.accounts.find((entry) => entry.name === "service")?.links).toEqual([
          { account: account.id, state: "linked" },
        ]);
        expect(yield* service.heard).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountsDeliveryResumes.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Slow hook across a restart",
          files: [
            {
              path: "index.ts",
              content: appSource(service.origin, {
                secondKey: "user",
                slowLinkHook: true,
                reportsHooks: true,
              }),
            },
            manifest,
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
        const connection = yield* body(
          Connection,
          yield* send("POST", "/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "key", scope: "user" },
          }),
        );
        const submitted = yield* send("POST", "/v1/account-connections/submit", {
          connection: connection.id,
          owner: "local",
          method: "key",
          label: "Across a restart",
          fields: { api_key: "restart-key-value" },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const heardLink = (hook: string) =>
          service.heard.pipe(
            Effect.flatMap((heard) =>
              heard.some((call) => call.hook === hook && call.cause === "link")
                ? Effect.succeed(heard)
                : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 240 }),
          );
        yield* heardLink("link-started");
        yield* serverControl("kill");
        yield* serverControl("start");
        const heard = yield* heardLink("link").pipe(
          Effect.tapError(() =>
            Effect.flatMap(service.heard, (calls) =>
              evidence.json("heard-after-restart.json", calls),
            ),
          ),
        );
        yield* evidence.json("heard-after-restart.json", heard);
        const forLink = heard.filter((call) => call.cause === "link").map((call) => call.hook);
        expect(forLink.filter((hook) => hook === "link-started").length).toBeGreaterThanOrEqual(2);
        expect(forLink.at(-1)).toBe("link");
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountsControlCallHeld.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Control plane held",
          files: [
            {
              path: "index.ts",
              content: appSource(service.origin, { secondKey: "user", reportsHooks: true }),
            },
            manifest,
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
        const connection = yield* body(
          Connection,
          yield* send("POST", "/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "key", scope: "user" },
          }),
        );
        const linkedAt = Date.now();
        const submitted = yield* send("POST", "/v1/account-connections/submit", {
          connection: connection.id,
          owner: "local",
          method: "key",
          label: "Held control plane",
          fields: { api_key: "held-key-value" },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const heard = yield* service.heard.pipe(
          Effect.flatMap((calls) =>
            calls.some((call) => call.hook === "link" && call.cause === "link")
              ? Effect.succeed(calls)
              : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 120 }),
          Effect.tapError(() =>
            Effect.flatMap(service.heard, (calls) => evidence.json("heard.json", calls)),
          ),
        );
        const deliveredWithinMs = Date.now() - linkedAt;
        yield* evidence.json("heard.json", { deliveredWithinMs, heard });
        expect(
          heard.filter((call) => call.cause === "link").map((call) => call.hook),
          "the link hook ran once",
        ).toEqual(["link"]);
        expect(
          deliveredWithinMs,
          "the held read times out after 10 s and the next read delivers; waiting for the held answer would take 120 s",
        ).toBeLessThan(45_000);
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountsNamedClient.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "No discovery",
          files: [
            {
              path: "index.ts",
              content: `
import { Accounts, Provider } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const NoDiscovery = Provider.oauth2({
  name: "No discovery fixture",
  authorizationUrl: ${JSON.stringify(`${service.origin}/authorize`)},
  tokenUrl: ${JSON.stringify(`${service.origin}/token`)},
  scopes: ["read"],
  hosts: [${JSON.stringify(new URL(service.origin).host)}]
})

export const accounts = Accounts.declare({ user: { service: NoDiscovery } })

export const app = Layer.mergeAll(HttpRouter.add("GET", "/*", Effect.succeed(HttpServerResponse.text("no discovery"))))
`,
            },
            { ...manifest, content: manifest.content.replace("accounts-probe", "no-discovery") },
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
        const listed = yield* body(
          Schema.Struct({
            accounts: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                provider: Schema.Struct({ id: Schema.String }),
              }),
            ),
          }),
          yield* send("GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
        );
        const provider = listed.accounts.find((entry) => entry.name === "service")?.provider.id;
        expect(provider).toBeDefined();
        const issuers = yield* body(
          Schema.Array(Schema.Struct({ method: Schema.String, issuer: Schema.String })),
          yield* send("GET", `/v1/oauth-client-issuers?provider=${provider}`),
        );
        expect(
          issuers.map((entry) => entry.method),
          JSON.stringify(issuers),
        ).toEqual(["oauth"]);
        expect(new URL(issuers[0]?.issuer ?? "").origin, JSON.stringify(issuers)).toBe(
          service.origin,
        );
        const client = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* send("POST", "/v1/oauth-clients", {
            owner: "local",
            issuer: issuers[0]?.issuer,
            clientId: "named-client",
            clientSecret: "named-client-secret",
          }),
        );
        const connection = yield* body(
          Connection,
          yield* send("POST", "/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "service", scope: "user" },
          }),
        );
        const redirectUri = new URL("/api/oauth/callback", target.metadata.origin).href;
        const unnamed = yield* send("POST", "/v1/account-connections/oauth/start", {
          connection: connection.id,
          owner: "local",
          method: "oauth",
          redirectUri,
        });
        const named = yield* send("POST", "/v1/account-connections/oauth/start", {
          connection: connection.id,
          owner: "local",
          method: "oauth",
          redirectUri,
          client: { id: client.id },
        });
        yield* evidence.json("starting-with-a-registered-client.json", {
          unnamed: { status: unnamed.status, body: unnamed.body },
          named: { status: named.status, body: named.body },
        });
        expect(unnamed.status).not.toBe(200);
        expect(unnamed.body).toMatchObject({ _tag: "OAuthClientUnavailable" });
        expect(named.status, JSON.stringify(named.body)).toBe(200);
        const started = yield* body(
          Schema.Struct({ status: Schema.Literal("redirect"), authorizationUrl: Schema.String }),
          named,
        );
        expect(new URL(started.authorizationUrl).searchParams.get("client_id")).toBe(
          "named-client",
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountsDescribed.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const Requirements = Schema.Struct({
          accounts: Schema.Record(Schema.String, Schema.Unknown),
        });
        const Declared = Schema.Struct({
          declared: Schema.Array(
            Schema.Struct({
              name: Schema.String,
              scope: Schema.String,
              provider: Schema.String,
              profile: Schema.Boolean,
            }),
          ),
          url: Schema.NullOr(Schema.String),
        });
        const Described = Schema.Struct({
          id: Schema.String,
          activeVersion: Schema.NullOr(Schema.String),
          requirements: Requirements,
          accounts: Declared,
        });
        const Answer = Schema.Struct({
          app: Described,
          accountChanges: Schema.Struct({
            required: Schema.Array(Schema.String),
            noLongerRequired: Schema.Array(Schema.String),
          }),
        });
        const first = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Described accounts",
          files: [
            { path: "index.ts", content: appSource(service.origin, { secondKey: "app" }) },
            { ...manifest, content: manifest.content.replace("accounts-probe", "described") },
          ],
        });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const deployed = yield* body(Answer, first);
        const appId = deployed.app.id;
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${appId}`).pipe(Effect.orDie));
        const declared = { key: "user", oauth: "user", shared: "app", second: "app" };
        const scopes = (accounts: typeof Declared.Type) =>
          Object.fromEntries(accounts.declared.map((entry) => [entry.name, entry.scope]));
        expect(
          deployed.app.requirements.accounts,
          "today's requirements stay empty for a new-format app",
        ).toEqual({});
        expect(scopes(deployed.app.accounts)).toEqual(declared);
        expect(
          deployed.app.accounts.declared.find((entry) => entry.name === "oauth")?.profile,
        ).toBe(true);
        expect(deployed.app.accounts.url).toContain(appId);
        expect(deployed.accountChanges).toEqual({
          required: ["key (user)", "oauth (user)", "second (app)", "shared (app)"],
          noLongerRequired: [],
        });
        const read = yield* body(Described, yield* send("GET", `/v1/apps/${appId}?owner=local`));
        expect(read.requirements.accounts).toEqual({});
        expect(
          read.activeVersion,
          "the SDK holds no version for a new-format app, so none of today's version-bound paths can reach it",
        ).toBeNull();
        expect(read.accounts).toEqual(deployed.app.accounts);
        const inList = (yield* body(
          Schema.Array(
            Schema.Struct({ id: Schema.String, accounts: Schema.optionalKey(Declared) }),
          ),
          yield* send("GET", `/v1/apps?owner=local`),
        )).find((entry) => entry.id === appId);
        expect(inList?.accounts).toEqual(deployed.app.accounts);
        const shown = yield* body(
          Schema.Struct({ app: Described }),
          yield* send("GET", `/dashboard/api/apps/${appId}`),
        );
        expect(shown.app.accounts, "the dashboard's app shows the accounts it declares").toEqual(
          deployed.app.accounts,
        );
        const listed = yield* body(
          Schema.Struct({
            accounts: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                owner: Schema.String,
                provider: Schema.Struct({ id: Schema.NullOr(Schema.String) }),
              }),
            ),
          }),
          yield* send("GET", `/dashboard/api/apps-host/apps/${appId}/accounts`),
        );
        expect(
          Object.fromEntries(listed.accounts.map((entry) => [entry.name, entry.owner])),
        ).toEqual(declared);
        for (const entry of listed.accounts)
          expect(entry.provider.id).toBe(
            read.accounts.declared.find((declared) => declared.name === entry.name)?.provider,
          );
        const connection = yield* body(
          Connection,
          yield* send("POST", "/v1/account-connections", {
            owner: "local",
            target: { app: appId, requirement: "key", scope: "user" },
          }),
        );
        const account = yield* body(
          Completed,
          yield* send("POST", "/v1/account-connections/submit", {
            connection: connection.id,
            owner: "local",
            method: "key",
            label: "Described",
            fields: { api_key: "described-key-value" },
          }),
        );
        const linkedByToday = yield* send(
          "PUT",
          `/dashboard/api/apps/${appId}/accounts/user/key/${account.id}`,
        );
        yield* evidence.json("described-accounts.json", {
          deployed: deployed.app.accounts,
          read: read.accounts,
          linked: { status: linkedByToday.status, body: linkedByToday.body },
        });
        expect(linkedByToday.status, JSON.stringify(linkedByToday.body)).toBe(200);
        expect(linkedByToday.body).toMatchObject({
          requirement: "key",
          account: { id: account.id },
        });
        for (const [method, path] of [
          ["GET", `/dashboard/api/apps/${appId}/accounts/user/key`],
          ["GET", `/dashboard/api/apps/${appId}/accounts/app/shared`],
          ["POST", `/account-connect/api/apps/${appId}/accounts/user/key/connections`],
        ] as const) {
          const answer = yield* send(method, path, method === "POST" ? {} : undefined);
          expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).toBe(200);
          expect(JSON.stringify(answer.body)).not.toContain("NewFormatAppAccounts");
        }
        const second = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          app: appId,
          files: [
            { path: "index.ts", content: appSource(service.origin, { secondKey: "user" }) },
            { ...manifest, content: manifest.content.replace("accounts-probe", "described") },
          ],
        });
        expect(second.status, JSON.stringify(second.body)).toBe(200);
        expect((yield* body(Answer, second)).accountChanges).toEqual({
          required: ["second (user)"],
          noLongerRequired: ["second (app)"],
        });
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountsRemovals.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const service = yield* fakeOAuthService;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const post = (path: string, payload: unknown) => send("POST", path, payload);
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const deployed = yield* post("/v1/apps/deploy", { owner: "local", name, files });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const { app } = yield* body(Deployed, deployed);
            yield* Effect.addFinalizer(() =>
              send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
            );
            return app;
          });

        const app = yield* deploy("Accounts probe", [
          { path: "index.ts", content: appSource(service.origin, { secondKey: "user" }) },
          manifest,
        ]);
        const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-removals", {
          mode: "native",
        });
        const raw = (label: string, slug: string, name: string, input: unknown) =>
          Effect.gen(function* () {
            const result = yield* client.use(label, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${name}`, input } },
                },
                undefined,
                { signal },
              ),
            );
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return result.structuredContent;
          });
        const toolOn =
          (slug: string) =>
          <A>(label: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
            Effect.flatMap(raw(label, slug, name, input), (content) =>
              Effect.map(
                Schema.decodeUnknownEffect(called(schema))(content),
                (decoded) => decoded.execution.value.value,
              ),
            );
        const eventually = <A>(
          read: Effect.Effect<A, unknown, never>,
          ready: (value: A) => boolean,
        ) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
        const keyConnection = yield* body(
          Connection,
          yield* post("/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "key", scope: "user" },
          }),
        );
        const submitted = yield* post("/v1/account-connections/submit", {
          connection: keyConnection.id,
          owner: "local",
          method: "key",
          label: "Personal",
          fields: { api_key: "removals-key-value" },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const replacementAccount = (yield* body(Completed, submitted)).id;
        const removedApp = yield* deploy("Accounts probe four", [
          {
            path: "index.ts",
            content: appSource(service.origin, { secondKey: "user", reportsHooks: true }),
          },
          manifest,
        ]);
        const linkedFour = yield* send("PUT", `${pages}/${removedApp.id}/accounts/key/link`, {
          account: replacementAccount,
        });
        expect(linkedFour.status, JSON.stringify(linkedFour.body)).toBe(200);
        yield* eventually(
          toolOn(removedApp.slug)(
            "The app to remove has its account linked",
            "hooks",
            {},
            HookCalls,
          ),
          (calls) => calls.some((call) => call.hook === "link"),
        );
        const linksBeforeRemoval = yield* send("GET", `${pages}/${removedApp.id}/accounts`);
        const removalStarted = Date.now();
        const deletedApp = yield* send("DELETE", `/v1/apps/${removedApp.id}`);
        const removal = {
          removalMs: Date.now() - removalStarted,
          links: linksBeforeRemoval.body,
          heard: yield* service.heard,
        };
        yield* evidence.json("app-removal.json", removal);
        expect(deletedApp.status, JSON.stringify(deletedApp.body)).toBe(200);
        expect(removal.heard, JSON.stringify(removal)).toContainEqual({
          hook: "unlink",
          name: "key",
          cause: "removed",
        });

        const slowRemoved = yield* deploy("Accounts probe five", [
          {
            path: "index.ts",
            content: appSource(service.origin, {
              secondKey: "user",
              slowLinkHook: true,
              reportsHooks: true,
            }),
          },
          manifest,
        ]);
        const heardBeforeFive = (yield* service.heard).length;
        const linkedFive = yield* send("PUT", `${pages}/${slowRemoved.id}/accounts/key/link`, {
          account: replacementAccount,
        });
        expect(linkedFive.status, JSON.stringify(linkedFive.body)).toBe(200);
        yield* service.heard.pipe(
          Effect.flatMap((heard) =>
            heard
              .slice(heardBeforeFive)
              .some((call) => call.hook === "link-started" && call.cause === "link")
              ? Effect.void
              : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
        );
        const slowRemovalStarted = Date.now();
        const slowDeleted = yield* send("DELETE", `/v1/apps/${slowRemoved.id}`);
        const slowRemoval = {
          removalMs: Date.now() - slowRemovalStarted,
          heard: (yield* service.heard).slice(heardBeforeFive),
        };
        yield* evidence.json("removal-during-a-hook.json", slowRemoval);
        expect(slowDeleted.status, JSON.stringify(slowDeleted.body)).toBe(200);
        expect(slowRemoval.removalMs, JSON.stringify(slowRemoval)).toBeGreaterThan(3_000);
        expect(
          slowRemoval.heard.filter((call) => call.cause === "link").map((call) => call.hook),
          JSON.stringify(slowRemoval),
        ).toEqual(["link-started", "link"]);

        const leaving = yield* deploy("Accounts probe six", [
          {
            path: "index.ts",
            content: appSource(service.origin, { secondKey: "user", reportsHooks: true }),
          },
          manifest,
        ]);
        const linkedSix = yield* send("PUT", `${pages}/${leaving.id}/accounts/key/link`, {
          account: replacementAccount,
        });
        expect(linkedSix.status, JSON.stringify(linkedSix.body)).toBe(200);
        const heardBeforeLeaving = (yield* service.heard).length;
        const ended = yield* send("POST", "/dashboard/api/apps-host/members/local/end-links", {
          owner: "local",
          app: leaving.id,
        });
        expect(ended.status, JSON.stringify(ended.body)).toBe(200);
        expect(ended.body).toEqual({ ended: 1 });
        const LinksOf = Schema.Struct({
          accounts: Schema.Array(
            Schema.Struct({ name: Schema.String, links: Schema.Array(Schema.Unknown) }),
          ),
        });
        yield* eventually(
          Effect.flatMap(send("GET", `${pages}/${leaving.id}/accounts`), (reply) =>
            body(LinksOf, reply),
          ),
          (listed) => listed.accounts.every((entry) => entry.links.length === 0),
        );
        expect((yield* service.heard).slice(heardBeforeLeaving)).toContainEqual({
          hook: "unlink",
          name: "key",
          cause: "unlink",
        });
        const stillLinkedElsewhere = yield* body(
          LinksOf,
          yield* send("GET", `${pages}/${app.id}/accounts`),
        );
        expect(
          stillLinkedElsewhere.accounts.find((entry) => entry.name === "key")?.links.length,
        ).toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
