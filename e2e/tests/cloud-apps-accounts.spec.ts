import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Fiber, Redacted, Ref, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { googleEmulator, type GoogleEmulator } from "../support/google-emulator.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { Browser } from "../support/browser.ts";
import { Target, driver } from "../support/platform.ts";
import { FixtureActors, fixtureRequest } from "../sdk/fixtures.ts";
import { freeSeat } from "../support/seats.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

const settingsApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "cloud-settings",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Settings } from "apps"
import { Config, Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const settings = Settings.declare({
  TIME_ZONE: Settings.text("Time zone", { default: "UTC" }),
  API_SECRET: Settings.secret("API secret")
})

const Read = Schema.Struct({ timeZone: Schema.String, secretLength: Schema.NullOr(Schema.Number) })
const ReadTool = Tool.make("read_settings", { success: Read }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(ReadTool)
const ToolsLive = Tools.toLayer({
  read_settings: () =>
    Effect.gen(function*() {
      const timeZone = yield* Config.String("TIME_ZONE").pipe(Effect.orDie)
      const secret = yield* Effect.option(settings.API_SECRET)
      return { timeZone, secretLength: secret._tag === "Some" ? Redacted.value(secret.value).length : null }
    })
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "cloud-settings",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const mailboxApp = (emulator: GoogleEmulator) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "cloud-mailbox",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Gmail as RealGmail } from "apps/providers/google"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const { discover: _discover, ...realOAuth } = RealGmail.description.auth["oauth"]!
const Mailbox = Provider.make({
  name: "Gmail",
  auth: { oauth: {
    ...realOAuth,
    issuer: ${JSON.stringify(emulator.base)},
    authorizationUrl: ${JSON.stringify(`${emulator.base}/o/oauth2/v2/auth`)},
    tokenUrl: ${JSON.stringify(`${emulator.base}/oauth2/token`)},
    revocationUrl: ${JSON.stringify(`${emulator.base}/oauth2/revoke`)},
    tokenEndpointAuthMethod: "client_secret_post"
  } },
  hosts: [${JSON.stringify(emulator.host)}],
  check: ${checkSource(`${emulator.base}/oauth2/v2/userinfo`, { externalId: "email", email: "email" })}
})

export const accounts = Accounts.declare({ user: { mailbox: Mailbox } })

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const token = yield* event.account.credential.pipe(
      Effect.map(() => "works"),
      Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag)))
    )
    yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, cause TEXT, who TEXT, external_id TEXT, token TEXT, at INTEGER)\`
    yield* sql\`INSERT INTO hook_calls VALUES (\${hook}, \${event.cause}, \${event.account.userId ?? "app"}, \${event.account.externalId}, \${token}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const Labels = Schema.Struct({ ok: Schema.Boolean, status: Schema.optionalKey(Schema.Number), error: Schema.optionalKey(Schema.String) })
const Hook = Schema.Struct({ hook: Schema.String, cause: Schema.String, who: Schema.String, external_id: Schema.NullOr(Schema.String), token: Schema.String })
const LabelsTool = Tool.make("labels", { success: Labels }).annotate(Tool.Readonly, true)
const HooksTool = Tool.make("hooks", { success: Schema.Array(Hook) }).annotate(Tool.Readonly, true)
const LabelsOfTool = Tool.make("labels_of", { parameters: Schema.Struct({ userId: Schema.String }), success: Labels }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(LabelsTool, HooksTool, LabelsOfTool)
const ToolsLive = Tools.toLayer({
  labels: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mailbox.mine
      const response = yield* account.http.get(${JSON.stringify(`${emulator.gmailApi}/labels`)})
      return { ok: true, status: response.status }
    }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))),
  labels_of: ({ userId }) =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mailbox.of(userId)
      const response = yield* account.http.get(${JSON.stringify(`${emulator.gmailApi}/labels`)})
      return { ok: true, status: response.status }
    }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))),
  hooks: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, cause TEXT, who TEXT, external_id TEXT, at INTEGER)\`
      return yield* sql<any>\`SELECT hook, cause, who, external_id, token FROM hook_calls ORDER BY at\`
    }).pipe(Effect.orDie)
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "cloud-mailbox",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const Started = Schema.Struct({ authorizationUrl: Schema.String });

const keyReturnApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "cloud-return-key",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({ name: "Return key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)
const ToolsLive = Tools.toLayer({ ping: () => Effect.succeed("pong") })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "cloud-return-key",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const AccountLinks = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ state: Schema.String })),
    }),
  ),
});
const Completed = Schema.Struct({ id: Schema.String });
const Created = Schema.Struct({ id: Schema.String });
const Labels = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(Schema.String),
});
const Hook = Schema.Struct({
  hook: Schema.String,
  cause: Schema.String,
  who: Schema.String,
  external_id: Schema.NullOr(Schema.String),
  token: Schema.String,
});
const Uses = Schema.Struct({
  uses: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      hostCaller: Schema.NullOr(Schema.String),
      claimedCaller: Schema.NullOr(Schema.String),
    }),
  ),
});

const keyedApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider, Settings } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { env } from "cloudflare:workers"

const Key = Provider.apiKey({ name: "Isolation key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })
export const settings = Settings.declare({ API_SECRET: Settings.secret("API secret") })

const Forge = Schema.Struct({
  name: Schema.String,
  userId: Schema.String,
  accountId: Schema.optionalKey(Schema.String)
})
const ForgeTool = Tool.make("forge", { parameters: Forge, success: Schema.Unknown }).annotate(Tool.Readonly, true)
const SettingsTool = Tool.make("own_settings", { success: Schema.Unknown }).annotate(Tool.Readonly, true)
const OwnersTool = Tool.make("owners_of", { parameters: Schema.Struct({ name: Schema.String }), success: Schema.Unknown }).annotate(Tool.Readonly, true)
const TimingsTool = Tool.make("timings", { parameters: Schema.Struct({ userId: Schema.String }), success: Schema.Unknown }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(ForgeTool, SettingsTool, OwnersTool, TimingsTool)
const host = (env as any).EXECUTOR
const ToolsLive = Tools.toLayer({
  forge: ({ name, userId, accountId }) =>
    Effect.promise(() => host.accounts.token(
      { name, owner: { kind: "user", userId }, ...(accountId === undefined ? {} : { accountId }) },
      { caller: userId }
    )),
  own_settings: () => Effect.promise(() => host.settings.read()),
  owners_of: ({ name }) => Effect.promise(() => host.accounts.owners(name)),
  timings: ({ userId }) =>
    Effect.promise(async () => {
      const settings: Array<number> = []
      const token: Array<number> = []
      for (let round = 0; round < 5; round++) {
        let started = Date.now()
        await host.settings.read()
        settings.push(Date.now() - started)
        started = Date.now()
        await host.accounts.token({ name: "key", owner: { kind: "user", userId } }, { caller: userId })
        token.push(Date.now() - started)
      }
      return { settings, token }
    })
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: ${JSON.stringify(name)},
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const Read = Schema.Struct({ timeZone: Schema.String, secretLength: Schema.NullOr(Schema.Number) });
const Called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ ok: Schema.Literal(true), value: schema }),
    }),
  });
const Listed = Schema.Struct({
  settings: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.String,
      set: Schema.Boolean,
      value: Schema.NullOr(Schema.String),
    }),
  ),
});

const setup = Effect.gen(function* () {
  const api = yield* Api,
    actors = yield* Actors,
    mcp = yield* McpClient,
    evidence = yield* Evidence;
  const organization = actors.organization.id,
    prefix = `/api/organizations/${organization}`;
  const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
  yield* Effect.addFinalizer(() =>
    Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), { discard: true }),
  );
  const deploy = (actor: Session, name: string, files: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, { name, files });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
      const app = yield* body(Deployed, deployed);
      cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`));
      return app;
    });
  const agent = (actor: Session, label: string, agentOrganization: string = organization) =>
    Effect.gen(function* () {
      const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
        name: `Cloud accounts ${label}`,
      });
      expect(issued.status, JSON.stringify(issued.body)).toBe(200);
      const key = yield* body(Token, issued);
      cleanups.push(api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }));
      const client = yield* mcp.connect(key.key, `cloud-apps-accounts-${label}`, {
        organization: agentOrganization,
        mode: "model",
      });
      return <A>(
        step: string,
        slug: string,
        tool: string,
        schema: Schema.Codec<A>,
        input: unknown = {},
      ) =>
        Effect.gen(function* () {
          const result = yield* client.use(`${label}: ${step}`, (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
              },
              undefined,
              { signal },
            ),
          );
          yield* evidence.json(
            `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
            result.structuredContent,
          );
          return (yield* Schema.decodeUnknownEffect(Called(schema))(result.structuredContent))
            .execution.value.value;
        });
    });
  return { api, actors, deploy, agent, evidence };
});

const otherOrganisationBoundMs = 10_000;

const eventually = <A>(
  read: Effect.Effect<A, unknown>,
  ready: (value: A) => boolean,
  wait: { readonly what?: string; readonly times?: number } = {},
) =>
  read.pipe(
    Effect.flatMap((value) =>
      ready(value)
        ? Effect.succeed(value)
        : Effect.fail(wait.what === undefined ? "not yet" : `not yet: ${wait.what}`),
    ),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: wait.times ?? 45 }),
  );

const overdueRingWaits = 150;

layer(HostedLive, { excludeTestServices: true })("Cloud app accounts and settings", (it) => {
  it.effect(scenarios.cloudAppsOverdueSweep.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const telemetry = yield* Telemetry,
          evidence = yield* Evidence;
        const since = Date.now();
        const ticks = telemetry.searchRecent("apps-host.account_events.overdue", {}, 6).pipe(
          Effect.map((found) =>
            found.data
              .map(({ span }) => ({ at: Date.parse(span.startTime), tags: span.tags }))
              .filter((tick) => tick.at >= since)
              .sort((a, b) => a.at - b.at),
          ),
        );
        const seen = yield* ticks.pipe(
          Effect.filterOrFail(
            (found) => found.length >= 2,
            () => new Error("the minute cron has not run the overdue sweep twice yet"),
          ),
          Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 21 }),
        );
        yield* evidence.json("overdue-sweep-ticks.json", seen);
        const gaps = seen.slice(1).map((tick, index) => tick.at - (seen[index]?.at ?? tick.at));
        expect(
          gaps.every((gap) => gap >= 30_000 && gap <= 150_000),
          `the sweep runs once per minute cron tick: ${JSON.stringify(gaps)}`,
        ).toBe(true);
      }),
    ),
  );

  it.effect(scenarios.cloudAppsSettings.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, agent, evidence } = yield* setup;
        const app = yield* deploy(
          actors.owner,
          `Settings ${randomUUID().slice(0, 8)}`,
          settingsApp,
        );
        const base = `/dashboard/api/apps-host/apps/${app.id}/settings`;
        const call = yield* agent(actors.owner, "owner");
        const read = (step: string) => call(step, app.slug, "read_settings", Read);

        expect(yield* read("The app reads its defaults")).toEqual({
          timeZone: "UTC",
          secretLength: null,
        });

        const memberWrites = yield* api.request(actors.member, "PUT", `${base}/TIME_ZONE`, {
          value: "Member/Zone",
        });
        expect(memberWrites.status, JSON.stringify(memberWrites.body)).toBe(403);
        expect(memberWrites.body).toMatchObject({ _tag: "Refused" });

        const zone = yield* api.request(actors.owner, "PUT", `${base}/TIME_ZONE`, {
          value: "Mars/Base",
        });
        expect(zone.status, JSON.stringify(zone.body)).toBe(200);
        expect(
          yield* eventually(
            read("The app restarts with the changed setting"),
            (value) => value.timeZone === "Mars/Base",
          ),
        ).toEqual({ timeZone: "Mars/Base", secretLength: null });

        const secret = `cloud-secret-${randomUUID()}`;
        const saved = yield* api.request(actors.owner, "PUT", `${base}/API_SECRET`, {
          value: secret,
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        expect(JSON.stringify(saved.body)).not.toContain(secret);
        const listed = yield* api.request(actors.owner, "GET", base);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(JSON.stringify(listed.body), "a secret is never returned").not.toContain(secret);
        const settings = (yield* body(Listed, listed)).settings;
        yield* evidence.json("settings-listed.json", settings);
        expect(settings).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "API_SECRET", kind: "secret", set: true, value: null }),
            expect.objectContaining({ name: "TIME_ZONE", set: true, value: "Mars/Base" }),
          ]),
        );
        expect(
          yield* eventually(
            read("The app reads the secret it was given"),
            (value) => value.secretLength !== null,
          ),
        ).toEqual({ timeZone: "Mars/Base", secretLength: secret.length });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.cloudAppsSettingsPages.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, evidence } = yield* setup;
        const app = yield* deploy(
          actors.owner,
          `Settings pages ${randomUUID().slice(0, 8)}`,
          settingsApp,
        );
        const base = `/dashboard/api/apps-host/apps/${app.id}/settings`;
        const before = yield* body(Listed, yield* api.request(actors.owner, "GET", base));
        expect(before.settings).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: "API_SECRET",
              kind: "secret",
              set: false,
              value: null,
            }),
            expect.objectContaining({ name: "TIME_ZONE", kind: "text" }),
          ]),
        );
        const memberReads = yield* api.request(actors.member, "GET", base);
        expect(memberReads.status, JSON.stringify(memberReads.body)).toBe(403);
        expect(memberReads.body).toMatchObject({ _tag: "Refused" });
        const memberWrites = yield* api.request(actors.member, "PUT", `${base}/TIME_ZONE`, {
          value: "Member/Zone",
        });
        expect(memberWrites.status, JSON.stringify(memberWrites.body)).toBe(403);
        expect(memberWrites.body).toMatchObject({ _tag: "Refused" });
        expect(JSON.stringify(memberWrites.body)).toContain("manages the app");

        const secret = `cloud-secret-${randomUUID()}`;
        for (const [name, value] of [
          ["TIME_ZONE", "Mars/Base"],
          ["API_SECRET", secret],
        ] as const) {
          const saved = yield* api.request(actors.owner, "PUT", `${base}/${name}`, { value });
          expect(saved.status, `${name}: ${JSON.stringify(saved.body)}`).toBe(200);
          expect(JSON.stringify(saved.body)).not.toContain(secret);
        }
        const listed = yield* api.request(actors.owner, "GET", base);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(JSON.stringify(listed.body), "a secret is never returned").not.toContain(secret);
        const settings = (yield* body(Listed, listed)).settings;
        yield* evidence.json("settings-listed.json", settings);
        expect(settings).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "API_SECRET", kind: "secret", set: true, value: null }),
            expect.objectContaining({ name: "TIME_ZONE", set: true, value: "Mars/Base" }),
          ]),
        );
        const elsewhere = yield* api.request(
          actors.owner,
          "GET",
          "/dashboard/api/apps-host/apps/app_00000000-0000-4000-8000-000000000000/settings",
        );
        expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(403);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.cloudAppsConnectReturnsToApp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const browser = yield* Browser;
        const evidence = yield* Evidence;
        const origin = new URL((yield* Target).metadata.origin);
        const appUiHost = origin.hostname.replace(/\.executor\.engineering$/u, ".executor.website");
        const addressOf = (app: { readonly id: string; readonly slug: string }) =>
          Effect.succeed(`https://${app.slug}.${actors.organization.slug}.${appUiHost}`);
        const linksOf = (session: Session, app: string, name: string) =>
          Effect.flatMap(
            api.request(session, "GET", `/dashboard/api/apps-host/apps/${app}/accounts`),
            (answer) =>
              Effect.map(
                body(AccountLinks, answer),
                (view) => view.accounts.find((account) => account.name === name)?.links ?? [],
              ),
          );
        const suffix = randomUUID().slice(0, 8);

        const keyApp = yield* deploy(actors.owner, `Return key ${suffix}`, keyReturnApp);
        yield* setAudience(keyApp.id, { kind: "everyone" });
        const keyAddress = yield* addressOf(keyApp);
        const keyHost = new URL(keyAddress).host;
        yield* browser.login(actors.member);
        yield* browser.use("A full URL as the return address is refused", (page) =>
          page.goto(
            `${keyAddress}/_executor/accounts/link?name=key&return=${encodeURIComponent(`${keyAddress}/linked`)}`,
          ),
        );
        yield* browser.use("The refusal says the return must be a path", (page) =>
          page
            .getByText(
              "The return address must be a path on this app's own address, outside /_executor/.",
            )
            .waitFor(),
        );
        yield* browser.use("Start linking an API key from the app's own address", (page) =>
          page
            .goto(`${keyAddress}/_executor/accounts/link?name=key&return=%2Flinked`)
            .then(() =>
              page
                .getByRole("dialog")
                .getByRole("textbox", { name: "API key" })
                .waitFor({ timeout: 60_000 }),
            ),
        );
        const keyLanded = yield* browser.use(
          "Save the key on the dashboard, and land back on the app's page",
          (page) =>
            Promise.all([
              page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return url.host === keyHost && url.pathname === "/linked";
                },
                { timeout: 60_000 },
              ),
              page
                .getByRole("dialog")
                .getByRole("textbox", { name: "API key" })
                .fill("cloud-member-key-for-return")
                .then(() =>
                  page.getByRole("dialog").getByRole("button", { name: "Connect account" }).click(),
                ),
            ]).then(([response]) => response.status()),
        );
        expect(keyLanded, "the app answered the return itself, not a sign-in redirect").toBe(404);
        expect(
          (yield* linksOf(actors.member, keyApp.id, "key")).map((link) => link.state),
          "the member's key is linked once",
        ).toEqual(["linked"]);

        const inventory = yield* body(
          Inventory,
          yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
        );
        const emulator = yield* googleEmulator({
          name: `cloud-return-${suffix}`,
          redirectUri: inventory.accountSetup.redirectUri,
        });
        const email = `member-${suffix}@example.com`;
        yield* emulator.addUser({ email, name: "Cloud member" });
        const client = yield* api.request(actors.owner, "POST", `${prefix}/oauth-clients`, {
          issuer: emulator.base,
          clientId: emulator.client.clientId,
          clientSecret: Redacted.value(emulator.client.clientSecret),
        });
        expect(client.status, JSON.stringify(client.body)).toBe(200);
        const oauthApp = yield* deploy(
          actors.owner,
          `Return mailbox ${suffix}`,
          mailboxApp(emulator),
        );
        yield* setAudience(oauthApp.id, { kind: "everyone" });
        const oauthAddress = yield* addressOf(oauthApp);
        const oauthHost = new URL(oauthAddress).host;
        const visited: Array<string> = [];
        yield* browser.use("Start linking Gmail by OAuth from the app's own address", (page) => {
          page.on("framenavigated", (frame) => {
            if (frame === page.mainFrame()) visited.push(frame.url());
          });
          return page
            .goto(`${oauthAddress}/_executor/accounts/link?name=mailbox&return=%2Flinked`)
            .then(() => page.getByText("Connect Gmail").first().waitFor({ timeout: 60_000 }));
        });
        const oauthLanded = yield* browser.use(
          "Consent at Google, and land back on the app's page",
          (page) =>
            Promise.all([
              page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return url.host === oauthHost && url.pathname === "/linked";
                },
                { timeout: 90_000 },
              ),
              page
                .getByRole("button", { name: /^(Connect|Continue to) Gmail$/u })
                .click({ timeout: 30_000 })
                .then(() => page.getByText(email).first().click({ timeout: 30_000 })),
            ]).then(([response]) => response.status()),
        );
        expect(oauthLanded, "the app answered the return itself, not a sign-in redirect").toBe(404);
        yield* evidence.json("oauth-return-pages.json", visited);
        const atProvider = visited.findIndex(
          (url) => new URL(url).origin === new URL(emulator.base).origin,
        );
        expect(atProvider, "the link went through the provider").toBeGreaterThanOrEqual(0);
        expect(
          visited.slice(atProvider + 1).filter((url) => {
            const shown = new URL(url);
            return (
              shown.pathname.endsWith(`/apps/${oauthApp.id}`) &&
              shown.searchParams.get("view") === "accounts"
            );
          }),
          "after the provider, the link never stops on the dashboard's Accounts tab, where the naming dialog opens",
        ).toEqual([]);
        expect(
          (yield* linksOf(actors.member, oauthApp.id, "mailbox")).map((link) => link.state),
          "the member's Gmail account is linked once",
        ).toEqual(["linked"]);

        const fixtures = (yield* Target).fixtures;
        if (fixtures === undefined) return yield* Effect.die("Cloud runs own a fixture control");
        const outsideId = randomUUID().replaceAll("-", "");
        yield* Effect.addFinalizer(() =>
          fixtureRequest(fixtures, "/remove", { id: outsideId }).pipe(Effect.orDie),
        );
        const outside = yield* fixtureRequest(fixtures, "/actors", {
          id: outsideId,
          label: "Account link outsider",
        }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(FixtureActors)));
        expect(outside.organization.id).not.toBe(actors.organization.id);
        const outsiderAsked = yield* driver("GET the app's link page as an outsider", () =>
          fetch(`${keyAddress}/_executor/accounts/link?name=key&return=%2Flinked`, {
            redirect: "manual",
            headers: {
              cookie: outside.actors.member.cookies
                .map((cookie) => `${cookie.name}=${cookie.value}`)
                .join("; "),
              "sec-fetch-mode": "navigate",
              "sec-fetch-site": "none",
            },
          }).then((response) => ({
            status: response.status,
            location: response.headers.get("location"),
          })),
        );
        yield* evidence.json("outsider-link.json", outsiderAsked);
        expect(
          outsiderAsked.location === null ||
            !new URL(outsiderAsked.location, keyAddress).pathname.includes("/connections/"),
          "another organisation's member starts no connection at this app's link page",
        ).toBe(true);
        expect(
          (yield* linksOf(actors.member, keyApp.id, "key")).map((link) => link.state),
          "the app still has the member's one link and nothing from the outsider",
        ).toEqual(["linked"]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.cloudAppsAccounts.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const shared = yield* selfHostAppsHostSetup;
          const { api, actors, prefix, deploy, setAudience, userOf } = shared;
          const { agent: callAs } = yield* setup;
          const inventory = yield* body(
            Inventory,
            yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
          );
          const emulator = yield* googleEmulator({
            name: `cloud-accounts-${randomUUID().slice(0, 8)}`,
            redirectUri: inventory.accountSetup.redirectUri,
          });
          const email = `member-${randomUUID().slice(0, 8)}@example.com`;
          yield* emulator.addUser({ email, name: "Cloud member" });
          const client = yield* body(
            Schema.Struct({ client: Created }),
            yield* api.request(actors.owner, "POST", `${prefix}/oauth-clients`, {
              issuer: emulator.base,
              clientId: emulator.client.clientId,
              clientSecret: Redacted.value(emulator.client.clientSecret),
            }),
          );
          const app = yield* deploy(
            actors.owner,
            `Mailbox ${randomUUID().slice(0, 8)}`,
            mailboxApp(emulator),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const member = yield* userOf(actors.member);

          const connection = yield* body(
            Schema.Struct({ connection: Schema.String }),
            yield* api.request(
              actors.member,
              "POST",
              `/dashboard/api/apps-host/apps/${app.id}/accounts/mailbox/connections`,
            ),
          );
          const started = yield* body(
            Started,
            yield* api.request(
              actors.member,
              "POST",
              `${prefix}/connections/${connection.connection}/oauth/start`,
              { method: "oauth", client: { id: client.client.id } },
            ),
          );
          const completed = yield* api.request(
            actors.member,
            "POST",
            `${prefix}/connections/${connection.connection}/oauth/complete`,
            { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);
          const account = (yield* body(Completed, completed)).id;

          const call = yield* callAs(actors.member, "member");
          expect(
            yield* call("The app calls Gmail with the member's token", app.slug, "labels", Labels),
          ).toEqual({ ok: true, status: 200 });
          const linked = yield* eventually(
            call("The link hook ran", app.slug, "hooks", Schema.Array(Hook)),
            (rows) => rows.some((row) => row.hook === "link"),
            { what: "the link hook", times: overdueRingWaits },
          );
          expect(linked, "the link hook ran with the member's credential working").toContainEqual({
            hook: "link",
            cause: "link",
            who: member.id,
            external_id: email,
            token: "works",
          });
          const uses = yield* body(
            Uses,
            yield* api.request(
              actors.member,
              "GET",
              `/dashboard/api/apps-host/accounts/${account}/uses`,
            ),
          );
          expect(uses.uses).toContainEqual(
            expect.objectContaining({ app: app.id, hostCaller: member.id }),
          );

          const refuseOnce = emulatorRequest(emulator.base, "/_emulate/faults", {
            match: { method: "GET", pathPattern: "/gmail/v1/users/me/labels" },
            response: { status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED" } } },
            times: 1,
          });
          const AccountsPage = Schema.Struct({
            accounts: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                links: Schema.Array(Schema.Struct({ needsReconnection: Schema.Boolean })),
              }),
            ),
          });
          const needsReconnection = Effect.map(
            Effect.flatMap(
              api.request(actors.member, "GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
              (response) => body(AccountsPage, response),
            ),
            (page) =>
              page.accounts
                .find((entry) => entry.name === "mailbox")
                ?.links.map((link) => link.needsReconnection),
          );
          yield* refuseOnce;
          expect(
            yield* call(
              "A refused token is renewed and the call retried",
              app.slug,
              "labels",
              Labels,
            ),
          ).toEqual({ ok: true, status: 200 });
          expect(yield* needsReconnection).toEqual([false]);
          yield* Effect.sleep("31 seconds");
          yield* refuseOnce;
          expect(
            yield* call(
              "The renewed token refused later is renewed again",
              app.slug,
              "labels",
              Labels,
            ),
          ).toEqual({ ok: true, status: 200 });
          expect(yield* needsReconnection).toEqual([false]);

          const seat = yield* freeSeat;
          const leftAt = Date.now();
          yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));
          const ownerCall = yield* callAs(actors.owner, "owner");
          const ended = yield* eventually(
            ownerCall(
              "The member's unlink hook ran when they left",
              app.slug,
              "hooks",
              Schema.Array(Hook),
            ),
            (rows) => rows.some((row) => row.hook === "unlink"),
            { what: "the unlink hook after leaving", times: overdueRingWaits },
          );
          expect(
            Date.now() - leftAt,
            "the unlink hook ran on its first ring, forked from the departure's work after the response, before the overdue sweep could ring it again",
          ).toBeLessThan(30_000);
          expect(
            yield* ownerCall(
              "The departed member's link no longer gives a token",
              app.slug,
              "labels_of",
              Labels,
              { userId: member.id },
            ),
          ).toEqual({ ok: false, error: "NotLinked" });
          expect(
            ended,
            "the departed member's unlink hook ran, and their credential worked inside it",
          ).toContainEqual({
            hook: "unlink",
            cause: "unlink",
            who: member.id,
            external_id: email,
            token: "works",
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    420_000,
  );

  it.effect(scenarios.cloudAppsAccountsIsolation.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, agent: callAs, evidence } = yield* setup;
        const shared = yield* selfHostAppsHostSetup;
        const suffix = randomUUID().slice(0, 8);
        const other = yield* body(
          Schema.Struct({ id: Schema.String, slug: Schema.String }),
          yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
            name: `Accounts isolation ${suffix}`,
            slug: `accounts-isolation-${suffix}`,
            keepCurrentActiveOrganization: true,
          }),
        );
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
        );
        const bPrefix = `/api/organizations/${other.id}`;
        const bDeployed = yield* api.request(actors.member, "POST", `${bPrefix}/apps/deploy`, {
          name: `B keyed ${suffix}`,
          files: keyedApp("b-keyed"),
        });
        expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
        const bApp = yield* body(Deployed, bDeployed);
        const bOwner = yield* shared.userOf(actors.member);
        const bKeyValue = `b-key-${randomUUID()}`;
        const bSecret = `b-secret-${randomUUID()}`;
        const bConnection = yield* body(
          Schema.Struct({ connection: Schema.String }),
          yield* api.request(
            actors.member,
            "POST",
            `/dashboard/api/apps-host/apps/${bApp.id}/accounts/key/connections`,
          ),
        );
        const bLinked = yield* api.request(
          actors.member,
          "POST",
          `${bPrefix}/connections/${bConnection.connection}/submit`,
          { method: "key", label: "B key", fields: { api_key: bKeyValue } },
        );
        expect(bLinked.status, JSON.stringify(bLinked.body)).toBe(200);
        const bAccount = (yield* body(Completed, bLinked)).id;
        const bSet = yield* api.request(
          actors.member,
          "PUT",
          `/dashboard/api/apps-host/apps/${bApp.id}/settings/API_SECRET`,
          { value: bSecret },
        );
        expect(bSet.status, JSON.stringify(bSet.body)).toBe(200);

        const aApp = yield* deploy(actors.owner, `A keyed ${suffix}`, keyedApp("a-keyed"));
        const bApi = `/dashboard/api/apps-host/apps/${bApp.id}`;
        const aApi = `/dashboard/api/apps-host/apps/${aApp.id}`;
        const routes = [
          ["read B's accounts", "GET", `${bApi}/accounts`, undefined],
          ["read B's settings", "GET", `${bApi}/settings`, undefined],
          ["write B's secret", "PUT", `${bApi}/settings/API_SECRET`, { value: "from A" }],
          ["check B's setting", "POST", `${bApi}/settings/API_SECRET/check`, {}],
          ["start a link in B's app", "POST", `${bApi}/accounts/key/connections`, undefined],
          [
            "link B's account in B's app",
            "PUT",
            `${bApi}/accounts/key/link`,
            { account: bAccount },
          ],
          [
            "unlink B's member",
            "DELETE",
            `${bApi}/accounts/key/link?userId=${bOwner.id}`,
            undefined,
          ],
          ["check B's account", "POST", `${bApi}/accounts/key/check`, { account: bAccount }],
          [
            "read uses of B's account",
            "GET",
            `/dashboard/api/apps-host/accounts/${bAccount}/uses`,
            undefined,
          ],
          [
            "end B's member's links in B",
            "POST",
            `/dashboard/api/apps-host/members/${bOwner.id}/end-links`,
            { owner: `organization:${other.id}` },
          ],
          [
            "end B's member's links naming B's app under A",
            "POST",
            `/dashboard/api/apps-host/members/${bOwner.id}/end-links`,
            { owner: `organization:${actors.organization.id}`, app: bApp.id },
          ],
          [
            "link B's account into A's app",
            "PUT",
            `${aApi}/accounts/key/link`,
            { account: bAccount },
          ],
        ] as const;
        const tried: Array<{ route: string; status: number }> = [];
        for (const [label, method, path, payload] of routes) {
          const answer = yield* api.request(actors.owner, method, path, payload);
          tried.push({
            route: `${method} ${path.replace(bApp.id, "<B app>").replace(aApp.id, "<A app>").replace(bAccount, "<B account>").replace(bOwner.id, "<B member>")}`,
            status: answer.status,
          });
          expect([403, 404], `${label}: ${answer.status} ${JSON.stringify(answer.body)}`).toContain(
            answer.status,
          );
          expect(JSON.stringify(answer.body), label).not.toContain(bSecret);
          expect(JSON.stringify(answer.body), label).not.toContain(bKeyValue);
        }

        const call = yield* callAs(actors.owner, "a-owner");
        const aOwner = yield* shared.userOf(actors.owner);
        const forged = [
          ["B's member by id", { name: "key", userId: bOwner.id }],
          ["B's account by id", { name: "key", userId: bOwner.id, accountId: bAccount }],
          ["B's account under A's caller", { name: "key", userId: aOwner.id, accountId: bAccount }],
        ] as const;
        for (const [label, input] of forged) {
          const result = yield* call(
            `A's app forges ${label}`,
            aApp.slug,
            "forge",
            Schema.Unknown,
            input,
          );
          tried.push({ route: `EXECUTOR.accounts.token (${label})`, status: 0 });
          expect(JSON.stringify(result), label).not.toContain(bKeyValue);
          expect(result, label).toMatchObject({ ok: false });
        }
        const ownSettings = yield* call(
          "A's app reads its settings",
          aApp.slug,
          "own_settings",
          Schema.Unknown,
        );
        tried.push({ route: "EXECUTOR.settings.read", status: 0 });
        expect(JSON.stringify(ownSettings)).not.toContain(bSecret);
        const owners = yield* call("A's app lists owners", aApp.slug, "owners_of", Schema.Unknown, {
          name: "key",
        });
        tried.push({ route: "EXECUTOR.accounts.owners", status: 0 });
        expect(JSON.stringify(owners)).not.toContain(bOwner.id);
        for (const [method, path] of [
          ["GET", `/apps/${bApp.id}/settings/read`],
          ["POST", `/apps/${bApp.id}/settings/read`],
          ["POST", `/apps/${bApp.id}/accounts/token`],
          ["POST", `/apps/${bApp.id}/accounts/owners`],
          ["POST", `/apps/${bApp.id}/accounts/rejected`],
          ["POST", `/apps/${bApp.id}/events/due`],
          ["POST", `/apps/${bApp.id}/events/start`],
          ["POST", `/apps/${bApp.id}/events/result`],
        ] as const) {
          const answer = yield* api.request(
            actors.owner,
            method,
            path,
            method === "POST"
              ? {
                  account: { name: "key", owner: { kind: "user", userId: bOwner.id } },
                  use: { caller: null },
                }
              : undefined,
          );
          tried.push({
            route: `public ${method} ${path.replace(bApp.id, "<B app>")}`,
            status: answer.status,
          });
          expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).not.toBe(200);
          expect(JSON.stringify(answer.body)).not.toContain(bSecret);
          expect(JSON.stringify(answer.body)).not.toContain(bKeyValue);
        }
        yield* evidence.json("routes-tried.json", tried);
        yield* shared.linkKey(actors.owner, aApp.id, "key", `a-key-${randomUUID()}`);
        const timings = yield* call(
          "A's app times its own reads",
          aApp.slug,
          "timings",
          Schema.Struct({
            settings: Schema.Array(Schema.Number),
            token: Schema.Array(Schema.Number),
          }),
          { userId: aOwner.id },
        );
        yield* evidence.json("capability-timings.json", timings);

        const stillLinked = yield* api.request(actors.member, "GET", `${bApi}/accounts`);
        expect(stillLinked.status, JSON.stringify(stillLinked.body)).toBe(200);
        expect(JSON.stringify(stillLinked.body), "B's link is untouched").toContain(bAccount);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsSettingsUnderLoad.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, agent, evidence } = yield* setup;
        const suffix = randomUUID().slice(0, 8);
        const other = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
            name: `Settings load ${suffix}`,
            slug: `settings-load-${suffix}`,
            keepCurrentActiveOrganization: true,
          }),
        );
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
        );
        const bDeployed = yield* api.request(
          actors.member,
          "POST",
          `/api/organizations/${other.id}/apps/deploy`,
          { name: `B settings ${suffix}`, files: settingsApp },
        );
        expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
        const bApp = yield* body(Deployed, bDeployed);
        const aApp = yield* deploy(actors.owner, `A settings ${suffix}`, settingsApp);
        const timedAs = (method: string, path: string, work: Effect.Effect<number, unknown>) =>
          Effect.gen(function* () {
            const startedAt = new Date().toISOString();
            const started = Date.now();
            const status = yield* work;
            return { method, path, status, ms: Date.now() - started, startedAt };
          });
        const timed = (actor: Session, method: "GET" | "PUT", path: string, payload?: unknown) =>
          timedAs(
            method,
            path,
            Effect.map(api.request(actor, method, path, payload), (answer) => answer.status),
          );
        const bCall = yield* agent(actors.member, "other", other.id);
        let bCalls = 0;
        const bTool = timedAs(
          "TOOL",
          `${bApp.slug}.read_settings`,
          Effect.suspend(() =>
            bCall(`B reads its own settings ${++bCalls}`, bApp.slug, "read_settings", Read),
          ).pipe(Effect.as(200)),
        );
        const writing = yield* Ref.make(true);
        const bSeen: Array<{
          method: string;
          path: string;
          status: number;
          ms: number;
          startedAt: string;
        }> = [];
        const bBase = `/dashboard/api/apps-host/apps/${bApp.id}`;
        const bRound = [
          timed(actors.member, "GET", `${bBase}/settings`),
          timed(actors.member, "GET", `${bBase}/accounts`),
          bTool,
        ];
        const bQuiet: typeof bSeen = [];
        for (let round = 0; round < 2; round++)
          for (const request of bRound) bQuiet.push(yield* request);
        const bLoop = yield* Effect.gen(function* () {
          while (yield* Ref.get(writing)) {
            for (const request of bRound) bSeen.push(yield* request);
          }
        }).pipe(Effect.forkScoped);
        const aBase = `/dashboard/api/apps-host/apps/${aApp.id}/settings`;
        const aWrites: Array<{
          method: string;
          path: string;
          status: number;
          ms: number;
          startedAt: string;
        }> = [];
        for (const [index, name] of [
          "TIME_ZONE",
          "API_SECRET",
          "TIME_ZONE",
          "API_SECRET",
          "TIME_ZONE",
          "API_SECRET",
        ].entries())
          aWrites.push(
            yield* timed(actors.owner, "PUT", `${aBase}/${name}`, {
              value: `${name === "TIME_ZONE" ? "Zone" : "secret"}-${index}-${suffix}`,
            }),
          );
        yield* Ref.set(writing, false);
        yield* Fiber.join(bLoop);
        yield* evidence.json("settings-under-load.json", { bQuiet, aWrites, bSeen });
        expect(aWrites.map((write) => write.status)).toEqual([200, 200, 200, 200, 200, 200]);
        expect(bSeen.length).toBeGreaterThan(0);
        expect(
          bSeen.filter((seen) => seen.status !== 200),
          "another organisation's own dashboard answers while one organisation writes settings",
        ).toEqual([]);
        expect(
          bSeen.filter((seen) => seen.ms > otherOrganisationBoundMs),
          "none of another organisation's requests waits on the writing organisation's work: each opens at most two database connections, each capped by the client at two 2.5 s attempts, and runs queries of milliseconds",
        ).toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
