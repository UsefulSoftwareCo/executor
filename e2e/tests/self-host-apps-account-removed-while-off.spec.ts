import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { serverControl } from "../support/server-control.ts";

const removedProbeApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "removed-probe",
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

const Key = Provider.apiKey({ name: "Removed probe service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const table = Effect.flatMap(SqlClient.SqlClient, (sql) => sql\`CREATE TABLE IF NOT EXISTS hook_calls (hook TEXT, cause TEXT, who TEXT, account TEXT, label TEXT, external TEXT, token TEXT, at INTEGER)\`)

const record = (hook: string) => (event: Accounts.HookEvent) =>
  Effect.gen(function*() {
    yield* table
    const sql = yield* SqlClient.SqlClient
    const token = yield* event.account.credential.pipe(
      Effect.map((credential) => Redacted.value(credential.token).length > 0 ? "works" : "empty"),
      Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag)))
    )
    yield* sql\`INSERT INTO hook_calls VALUES (\${hook}, \${event.cause}, \${event.account.userId ?? "app"}, \${event.account.accountId ?? ""}, \${event.account.label ?? ""}, \${event.account.externalId ?? "none"}, \${token}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, { onLink: record("link"), onUnlink: record("unlink") })

const Call = Schema.Struct({ hook: Schema.String, cause: Schema.String, who: Schema.String, account: Schema.String, label: Schema.String, external: Schema.String, token: Schema.String, at: Schema.Number })
const Calls = Tool.make("calls", { success: Schema.Array(Call) }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Calls)
const ToolsLive = Tools.toLayer({
  calls: () =>
    Effect.gen(function*() {
      yield* table
      const sql = yield* SqlClient.SqlClient
      return (yield* sql\`SELECT hook, cause, who, account, label, external, token, at FROM hook_calls ORDER BY at\`) as any
    }).pipe(Effect.orDie)
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "removed-probe",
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
  account: Schema.String,
  label: Schema.String,
  external: Schema.String,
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

layer(HostedLive, { excludeTestServices: true })("Self-host account removed while off", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountRemovedWhileOff.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, userOf, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const member = yield* userOf(actors.member);
          const app = yield* deploy(
            actors.owner,
            `Removed probe ${randomUUID().slice(0, 8)}`,
            removedProbeApp,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const calls = (step: string) =>
            Effect.flatMap(agent(actors.owner, "owner"), (asOwner) =>
              asOwner.tool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].calls`, input: {} } },
                Called,
              ),
            ).pipe(Effect.map((called) => called.execution.value.value));
          const hookRecords = (prefixOf: string) =>
            Effect.flatMap(
              api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/records/calls?kind=hook`),
              (response) => body(HookRecords, response),
            ).pipe(
              Effect.map((read) =>
                read.calls.filter((call) => call.name?.startsWith(prefixOf) === true),
              ),
            );
          const switchTo = (value: "true" | "false") =>
            Effect.gen(function* () {
              yield* serverControl("stop");
              yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
              yield* serverControl("start");
            });

          const label = `removed-probe-${app.slug}`;
          const account = yield* linkKey(actors.member, app.id, "key", label);
          yield* hookRecords("linked:").pipe(
            Effect.filterOrFail(
              (records) => records.some((call) => call.outcome === "ok"),
              () => new Error("not yet: the member's link hook"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          );
          const linked = (yield* calls("The link hook's record")).find(
            (row) => row.hook === "link",
          );
          expect(linked, "the link hook ran for the member's account").toMatchObject({
            who: member.id,
            label,
          });

          yield* switchTo("false");
          const removed = yield* api.request(
            actors.member,
            "DELETE",
            `${prefix}/accounts/${account}`,
          );
          expect(
            removed.status,
            `the member removes their own account with new-format apps off: ${JSON.stringify(removed.body)}`,
          ).toBe(200);
          yield* switchTo("true");

          yield* hookRecords("unlinking:").pipe(
            Effect.filterOrFail(
              (records) => records.length > 0,
              () => new Error("not yet: the unlink hook for the account removed while off"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
          );
          const unlinks = (yield* calls("The app's record after the setting is back on")).filter(
            (row) => row.hook === "unlink",
          );
          expect(
            unlinks,
            "the unlink hook ran once for the account removed while off",
          ).toHaveLength(1);
          expect(
            unlinks[0],
            "it ran with cause removed, for the member, naming the removed account by its label and external id, and its credential answered NotLinked",
          ).toMatchObject({
            cause: "removed",
            who: member.id,
            label,
            external: linked?.external,
            token: "error:NotLinked",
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
            read.accounts.find((entry) => entry.name === "key")?.links,
            "the link ended after the hook",
          ).toEqual([]);
          expect(
            read.hookFailures.filter((failure) => failure.hook === "unlink"),
            "no unlink hook is listed as failed or waiting",
          ).toEqual([]);

          yield* serverControl("restart");
          yield* Effect.sleep("5 seconds");
          expect(
            (yield* calls("The app's record after another restart")).filter(
              (row) => row.hook === "unlink",
            ),
            "the unlink hook still ran only once after another restart",
          ).toHaveLength(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
