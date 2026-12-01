import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { freeSeat } from "../support/seats.ts";

const unlinkProbeApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "unlink-probe",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Unlink probe service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const table = Effect.flatMap(SqlClient.SqlClient, (sql) => sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, cause TEXT, who TEXT, token TEXT, at INTEGER)\`)

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    yield* table
    const sql = yield* SqlClient.SqlClient
    const token = yield* event.account.credential.pipe(
      Effect.map((credential) => Redacted.value(credential.token).length > 0 ? "works" : "empty"),
      Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag)))
    )
    yield* sql\`INSERT INTO hook_calls VALUES (\${hook}, \${event.cause}, \${event.account.userId ?? "app"}, \${token}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const Call = Schema.Struct({ hook: Schema.String, cause: Schema.String, who: Schema.String, token: Schema.String, at: Schema.Number })
const Calls = Tool.make("calls", { success: Schema.Array(Call) }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Calls)
const ToolsLive = Tools.toLayer({
  calls: () =>
    Effect.gen(function*() {
      yield* table
      const sql = yield* SqlClient.SqlClient
      return (yield* sql\`SELECT hook, cause, who, token, at FROM hook_calls ORDER BY at\`) as any
    }).pipe(Effect.orDie)
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "unlink-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const HookCall = Schema.Struct({
  hook: Schema.String,
  cause: Schema.String,
  who: Schema.String,
  token: Schema.String,
  at: Schema.Number,
});
const Called = Schema.Struct({
  execution: Schema.Struct({ value: Schema.Struct({ value: Schema.Array(HookCall) }) }),
});
const HookRecords = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({ name: Schema.NullOr(Schema.String), outcome: Schema.String }),
  ),
});
const AccountsRead = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ state: Schema.String })),
    }),
  ),
  hookFailures: Schema.Array(
    Schema.Struct({ hook: Schema.String, error: Schema.NullOr(Schema.String) }),
  ),
});

layer(HostedLive, { excludeTestServices: true })("Self-host unlink hook", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountUnlinkHookAfterLostRings.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, userOf, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const member = yield* userOf(actors.member);
          const app = yield* deploy(
            actors.owner,
            `Unlink probe ${randomUUID().slice(0, 8)}`,
            unlinkProbeApp,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const asOwner = yield* agent(actors.owner, "owner");
          const calls = (step: string) =>
            Effect.map(
              asOwner.tool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].calls`, input: {} } },
                Called,
              ),
              (called) => called.execution.value.value,
            );

          yield* linkKey(actors.member, app.id, "key", `unlink-probe-${app.slug}`);
          const hookRecords = (prefixOf: string) =>
            Effect.flatMap(
              api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/records/calls?kind=hook`),
              (response) => body(HookRecords, response),
            ).pipe(
              Effect.map((read) =>
                read.calls.filter((call) => call.name?.startsWith(prefixOf) === true),
              ),
            );
          yield* hookRecords("linked:").pipe(
            Effect.filterOrFail(
              (calls) => calls.some((call) => call.outcome === "ok"),
              () => new Error("not yet: the member's link hook"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          );
          yield* Effect.sleep("10 seconds");

          const unlinkedAt = Date.now();
          const seat = yield* freeSeat;
          yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));
          const recorded = yield* hookRecords("unlinking:").pipe(
            Effect.filterOrFail(
              (calls) => calls.length > 0,
              () => new Error("not yet: the unlink hook after its first four rings were lost"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 120 }),
          );
          expect(
            recorded.map((call) => call.outcome),
            "the unlink hook ran once, and ran well",
          ).toEqual(["ok"]);
          const after = yield* calls("The app's own record of its hooks");
          expect(
            Date.now() - unlinkedAt,
            "the unlink's ring and three sweeps' rings were lost, so the hook ran past the old 60 s bound",
          ).toBeGreaterThan(60_000);
          const unlinks = after.filter((row) => row.hook === "unlink");
          expect(unlinks, "the unlink hook ran once").toHaveLength(1);
          expect(
            unlinks[0],
            "the hook ran for the member who left, and their credential worked inside it",
          ).toMatchObject({
            cause: "unlink",
            who: member.id,
            token: "works",
          });
          const read = yield* body(
            AccountsRead,
            yield* api.request(
              actors.owner,
              "GET",
              `/dashboard/api/apps-host/apps/${app.id}/accounts`,
            ),
          );
          expect(
            read.accounts.find((account) => account.name === "key")?.links,
            "the link ended after the hook",
          ).toEqual([]);
          expect(
            read.hookFailures.filter((failure) => failure.hook === "unlink"),
            "no unlink hook is listed as failed or waiting",
          ).toEqual([]);
          yield* Effect.sleep("3 seconds");
          expect(
            (yield* calls("The unlink hook still ran once")).filter((row) => row.hook === "unlink"),
            "the unlink hook still ran only once",
          ).toHaveLength(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
