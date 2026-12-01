import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { legacyStorage } from "../support/legacy-storage.ts";
import { McpClient } from "../support/mcp-client.ts";
import { serverControl } from "../support/server-control.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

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
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({ name: "Completer probe service", label: "API key", hosts: ["api.example.com"] })
const Other = Provider.apiKey({ name: "Completer other service", label: "API key", hosts: ["other.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key, other: Other } })

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)
const ToolsLive = Tools.toLayer({ ping: () => Effect.succeed("pong") })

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

const Refusal = Schema.Struct({ _tag: Schema.optionalKey(Schema.String) });
const Connection = Schema.Struct({ state: Schema.Struct({ status: Schema.String }) });
const AccountsRead = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ state: Schema.String })),
    }),
  ),
});

const completerSetup = Effect.gen(function* () {
  const setup = yield* selfHostAppsHostSetup;
  const { api, actors, prefix, deploy, setAudience } = setup;
  const suffix = randomUUID().slice(0, 8);
  const app = yield* deploy(actors.owner, `Completer ${suffix}`, keyedApp(`completer-${suffix}`));
  yield* setAudience(app.id, { kind: "everyone" });
  const other = yield* deploy(
    actors.owner,
    `Completer other ${suffix}`,
    keyedApp(`completer-other-${suffix}`),
  );
  yield* setAudience(other.id, { kind: "everyone" });
  const pending = (starter: Session, connection: string) =>
    Effect.flatMap(api.request(starter, "GET", `${prefix}/connections/${connection}`), (response) =>
      body(Connection, response),
    ).pipe(Effect.map((read) => read.state.status));
  const links = (appId: string) =>
    Effect.flatMap(
      api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${appId}/accounts`),
      (response) => body(AccountsRead, response),
    ).pipe(Effect.map((read) => read.accounts.flatMap((account) => account.links)));
  const refusal = (response: { readonly status: number; readonly body: unknown }) =>
    Effect.map(
      Schema.decodeUnknownEffect(Refusal)(response.body).pipe(Effect.orDie),
      (decoded) => ({
        status: response.status,
        tag: decoded._tag ?? null,
      }),
    );
  return { ...setup, suffix, app, other, pending, links, refusal };
});

layer(HostedLive, { excludeTestServices: true })("Who may complete an account connection", (it) => {
  it.effect(
    scenarios.selfHostAppsConnectionCompleter.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, startConnection, submitKey, suffix, app, pending, links, refusal } =
            yield* completerSetup;
          const byMember = yield* startConnection(actors.member, app.id, "key");
          const fromAdmin = yield* submitKey(actors.admin, byMember.connection, `admin-${suffix}`);
          expect(
            yield* refusal(fromAdmin),
            "another member of the organisation cannot complete a connection the member started",
          ).toEqual({ status: 403, tag: "OrganizationForbidden" });

          expect(
            yield* pending(actors.member, byMember.connection),
            "the member's connection is still pending after the refusal",
          ).toBe("pending");
          expect(yield* links(app.id), "the refusal linked no account").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsConnectionCompleterRecordedTarget.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            actors,
            startConnection,
            submitKey,
            suffix,
            app,
            other,
            pending,
            links,
            refusal,
          } = yield* completerSetup;
          const forApp = yield* startConnection(actors.owner, app.id, "key");
          const forRequirement = yield* startConnection(actors.owner, app.id, "key");
          const forScope = yield* startConnection(actors.owner, app.id, "key");
          yield* legacyStorage([
            {
              sql: `update hosted_connection_access set target = jsonb_set(target, '{app}', to_jsonb($2::text)) where connection_id = $1`,
              params: [forApp.connection, other.id],
            },
            {
              sql: `update hosted_connection_access set target = jsonb_set(target, '{requirement}', '"other"') where connection_id = $1`,
              params: [forRequirement.connection],
            },
            {
              sql: `update hosted_connection_access set target = jsonb_set(target, '{scope}', '"app"') where connection_id = $1`,
              params: [forScope.connection],
            },
          ]);
          yield* serverControl("start");
          for (const [label, started] of [
            ["app", forApp],
            ["requirement", forRequirement],
            ["scope", forScope],
          ] as const) {
            const submitted = yield* submitKey(
              actors.owner,
              started.connection,
              `${label}-${suffix}`,
            );
            expect(
              yield* refusal(submitted),
              `a completion whose recorded ${label} is not the connection's own is refused`,
            ).toEqual({ status: 403, tag: "AccountConnectionRefused" });
            expect(
              yield* pending(actors.owner, started.connection),
              `the connection whose recorded ${label} differs is still pending`,
            ).toBe("pending");
          }
          expect(yield* links(app.id), "no refused completion linked an account").toEqual([]);
          expect(yield* links(other.id), "nor did one link the other app").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
