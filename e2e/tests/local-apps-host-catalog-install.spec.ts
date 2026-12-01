import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { Api, body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { newFormatCatalogApp } from "../support/public-catalogs.ts";
import { scenarios } from "../test-plan.ts";

const Installed = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  copiedFrom: Schema.Struct({ name: Schema.String }),
});
const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, hostDeployment: Schema.optional(Schema.String) }),
);
const History = Schema.Array(Schema.Unknown);
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

layer(TestLive, { excludeTestServices: true })("Local catalog install", (it) => {
  it.effect(scenarios.localAppsHostCatalogInstall.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const installed = yield* session.send(
          "POST",
          "/dashboard/api/catalog/import",
          { entry: newFormatCatalogApp.id, name: `Notebook ${crypto.randomUUID().slice(0, 8)}` },
          headers,
        );
        expect(installed.status, JSON.stringify(installed.body)).toBe(200);
        const app = yield* body(Installed, installed);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const listed = yield* body(
          Listed,
          yield* session.send("GET", "/api/apps", undefined, headers),
        );
        const history = yield* body(
          History,
          yield* session.send("GET", `/api/apps/${app.id}/history`, undefined, headers),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-catalog-install");
        const call = (tool: string, input: unknown = {}) =>
          Effect.gen(function* () {
            const send = (name: string, args: unknown) =>
              client.use(`${name} ${tool}`, (c, signal) =>
                c.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                  signal,
                }),
              );
            let answer = yield* send("call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input },
            });
            const pending = Schema.decodeUnknownOption(Pending)(answer.structuredContent);
            if (pending._tag === "Some")
              answer = yield* send("resume", {
                requestId: pending.value.requestId,
                response: { action: "accept", content: {} },
              });
            return (yield* Schema.decodeUnknownEffect(Called)(answer.structuredContent)).execution
              .value.value;
          });
        const before = yield* call("count_items");
        yield* call("add_item", { text: "an item in the installed app" });
        const after = yield* call("count_items");
        yield* evidence.json("catalog-install.json", { app, history, before, after });
        expect(app.copiedFrom.name, "the install names the catalog package").toBe(
          newFormatCatalogApp.package,
        );
        expect(
          listed.find((entry) => entry.id === app.id)?.hostDeployment,
          "the app host serves the installed app",
        ).toBeDefined();
        expect(history.length, "the install's history starts fresh").toBe(1);
        expect(before, "the installed app's database starts empty").toBe(0);
        expect(after, "its tools write to its own database").toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
