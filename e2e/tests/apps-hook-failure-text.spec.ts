import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { McpClient } from "../support/mcp-client.ts";

const leakingHookApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "leaking-hook",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Data, Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({ name: "Leaking hook service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

class ProviderRefused extends Data.TaggedError("ProviderRefused")<{ readonly message: string }> {}

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) =>
    Effect.flatMap(event.account.accessToken, (token) =>
      Effect.fail(new ProviderRefused({ message: "provider said: invalid request for Bearer " + Redacted.value(token) }))
    )
})

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)
const ToolsLive = Tools.toLayer({ ping: () => Effect.succeed("pong") })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "leaking-hook",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const HookRecords = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      error: Schema.NullOr(
        Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});
const AccountsRead = Schema.Struct({
  hookFailures: Schema.Array(
    Schema.Struct({ hook: Schema.String, error: Schema.NullOr(Schema.String) }),
  ),
});

const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

layer(HostedLive, { excludeTestServices: true })("A hook's failure text", (it) => {
  it.effect(
    scenarios.selfHostAppsHookFailureText.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const app = yield* deploy(
            actors.owner,
            `Leaking hook ${randomUUID().slice(0, 8)}`,
            leakingHookApp,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const token = `leak-${randomUUID()}`;
          yield* linkKey(actors.member, app.id, "key", token);

          const failures = yield* Effect.flatMap(
            api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
            (response) => body(AccountsRead, response),
          ).pipe(
            Effect.map((read) => read.hookFailures.filter((failure) => failure.error !== null)),
            Effect.filterOrFail(
              (listed) => listed.length > 0,
              () => new Error("not yet: the failed link hook on the accounts page"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
          );
          const records = yield* Effect.flatMap(
            api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/records/calls?kind=hook`),
            (response) => body(HookRecords, response),
          ).pipe(
            Effect.map((read) =>
              read.calls.filter((call) => call.name?.startsWith("linked:") === true),
            ),
            Effect.filterOrFail(
              (calls) => calls.some((call) => call.outcome !== "ok"),
              () => new Error("not yet: the failed link hook's record"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          );
          const failed = records.filter((call) => call.outcome !== "ok");
          const shown = [
            ...failures.map((failure) => failure.error ?? ""),
            ...failed.map((call) => `${call.error?.tag ?? ""} ${call.error?.message ?? ""}`),
          ];
          const token12 = fingerprint(token);
          expect(
            shown.map((text) => ({ carriesToken: text.includes(token), token: token12 })),
            "no failure text on the page or in the hook's record carries the account's token",
          ).toEqual(shown.map(() => ({ carriesToken: false, token: token12 })));
          expect(
            shown.map((text) => text.includes("provider said") || text.includes("Bearer")),
            "none of the app's exception message crosses into the page or the record",
          ).toEqual(shown.map(() => false));
          expect(
            failed.map((call) => call.error?.tag),
            "the hook's record names the error's tag",
          ).toEqual(failed.map(() => "ProviderRefused"));
          expect(
            failures.map(
              (failure) =>
                (failure.error ?? "").includes("ProviderRefused") &&
                failed.some((call) => (failure.error ?? "").includes(call.id)),
            ),
            "the page shows the error's tag and the failed call's id, which the hook's record carries",
          ).toEqual(failures.map(() => true));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
