import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { newFormatCatalogApp } from "../support/public-catalogs.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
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
const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Self-host catalog install", (it) => {
  it.effect(scenarios.selfHostAppsHostCatalogInstall.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, agent, cleanups } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const name = `Notebook ${randomUUID().slice(0, 8)}`;
        const installed = yield* api.request(actors.owner, "POST", `${prefix}/apps/install`, {
          entry: newFormatCatalogApp.id,
          name,
        });
        expect(installed.status, JSON.stringify(installed.body)).toBe(200);
        const app = yield* body(Installed, installed);
        cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`));
        const listed = yield* body(
          Listed,
          yield* api.request(actors.owner, "GET", `${prefix}/apps`),
        );
        const history = yield* body(
          History,
          yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/history`),
        );
        const owner = yield* agent(actors.owner, "catalog-install");
        const call = (tool: string, input: unknown = {}) =>
          owner
            .tool(
              tool,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input } },
              Answered,
            )
            .pipe(Effect.map((answer) => answer.execution.value.value));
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
