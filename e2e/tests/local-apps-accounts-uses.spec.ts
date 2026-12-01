import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { usesManifest as manifest, usesSource as source } from "../support/uses-app.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const Completed = Schema.Struct({ id: Schema.String });
const Uses = Schema.Struct({
  uses: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      hostCaller: Schema.NullOr(Schema.String),
      hostCall: Schema.NullOr(Schema.String),
      uses: Schema.Number,
    }),
  ),
});
const pages = "/dashboard/api/apps-host/apps";

layer(TestLive, { excludeTestServices: true })("Local app account uses", (it) => {
  it.effect(scenarios.localAppsAccountsUses.title, (context) =>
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
        const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
          session.send(method, path, payload, headers);
        const deployed = yield* send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: "Uses probe",
          files: [{ path: "index.ts", content: source(service.origin) }, manifest],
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
          label: "Work",
          fields: { api_key: "uses-key-value" },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const account = (yield* body(Completed, submitted)).id;

        const checked = yield* send("POST", `${pages}/${app.id}/accounts/key/check`, { account });
        expect(checked.status, JSON.stringify(checked.body)).toBe(200);

        const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-uses", {
          mode: "native",
        });
        yield* client.use("Use the key in a tool call", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: {
                calls: { path: `tools[${JSON.stringify(app.slug)}].use_key`, input: {} },
              },
            },
            undefined,
            { signal },
          ),
        );

        const calls = (uses: typeof Uses.Type) =>
          uses.uses
            .filter((use) => use.app === app.id)
            .map((use) => `${use.hostCaller ?? "-"} ${use.hostCall ?? "-"}`)
            .sort();
        const recorded = yield* Effect.flatMap(
          send("GET", `/dashboard/api/apps-host/accounts/${account}/uses`),
          (reply) => body(Uses, reply),
        ).pipe(
          Effect.flatMap((uses) =>
            calls(uses).length >= 4 ? Effect.succeed(uses) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        yield* evidence.json("account-uses.json", recorded);
        expect(
          calls(recorded),
          "each use says what the call was: the link hook, the check Executor ran, the member's tool call, and the app's own background work",
        ).toEqual([
          "- hook:linked:key",
          "- outside any call",
          "- profile:key",
          "local tool:use_key",
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
