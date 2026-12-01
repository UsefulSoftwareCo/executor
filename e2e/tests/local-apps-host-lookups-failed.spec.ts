import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule } from "effect";
import { randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { serverControl } from "../support/server-control.ts";
import { scenarios } from "../test-plan.ts";

layer(TestLive, { excludeTestServices: true })(
  "Today's apps when the app host's lookups fail",
  (it) => {
    it.effect(
      scenarios.localAppsHostLookupsFailed.title,
      (context) =>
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
            const suffix = randomUUID().slice(0, 8);
            const deployed = yield* send("POST", "/v1/apps/deploy", {
              owner: "local",
              name: `Lookups deployed ${suffix}`,
              files: todaysFormatPing("deployed"),
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const versioned = (deployed.body as { app: { id: string; slug: string } }).app;
            const saved = yield* send("POST", "/v1/apps", {
              owner: "local",
              name: `Lookups saved ${suffix}`,
              files: todaysFormatPing("saved"),
            });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            const unversioned = saved.body as { id: string; slug: string };
            yield* Effect.addFinalizer(() =>
              Effect.forEach([versioned.id, unversioned.id], (id) =>
                send("DELETE", `/v1/apps/${id}?owner=local`).pipe(Effect.ignore),
              ),
            );
            const repositoriesRecovered = Effect.gen(function* () {
              const overview = yield* send("GET", "/dashboard/api/overview");
              const pending = JSON.stringify(overview.body).includes('"repository":null');
              if (pending) return yield* Effect.fail("repositories not yet recovered" as const);
            }).pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 120 }));
            const answers = (label: string) =>
              Effect.gen(function* () {
                yield* repositoriesRecovered;
                const client = yield* mcp.connect(target.apiKey, `lookups-${label}`);
                const call = (step: string, name: string, args: Record<string, unknown>) =>
                  Effect.map(
                    client.use(`${label}: ${step}`, (client, signal) =>
                      client.callTool({ name, arguments: args }, undefined, { signal }),
                    ),
                    (result) => ({
                      isError: result.isError ?? false,
                      content: result.structuredContent ?? result.content,
                    }),
                  );
                const read = (path: string) =>
                  Effect.map(send("GET", path), (response) => ({
                    status: response.status,
                    body: response.body,
                  }));
                return {
                  appList: yield* read("/v1/apps?owner=local"),
                  deployedApp: yield* read(`/v1/apps/${versioned.id}?owner=local`),
                  savedApp: yield* read(`/v1/apps/${unversioned.id}?owner=local`),
                  overview: yield* read("/dashboard/api/overview"),
                  search: yield* call("search every app", "search", {
                    query: "Lookups",
                    limit: 100,
                  }),
                  deployedCall: yield* call("call the deployed app", "call", {
                    calls: { path: `tools.${versioned.slug}.ping`, input: {} },
                  }),
                  savedCall: yield* call("call the app saved but never deployed", "call", {
                    calls: { path: `tools.${unversioned.slug}.ping`, input: {} },
                  }),
                };
              });
            const traced = (value: unknown) =>
              JSON.stringify(value).replaceAll(
                /(\\*"reference\\*":\\*")[0-9a-f]{32}/gu,
                "$1<trace>",
              );
            yield* serverControl("stop");
            yield* serverControl("start");
            const working = yield* answers("working");
            yield* serverControl("stop");
            yield* serverControl("environment", 200, {
              EXECUTOR_TEST_APPS_HOST_FAIL_LOOKUPS: "true",
            });
            yield* serverControl("start");
            const failing = yield* answers("failing");
            yield* evidence.json("lookups-failed.json", { working, failing });
            expect(
              JSON.stringify(working.search),
              "the search lists both of today's apps, as it would with the app host's lookups working",
            ).toContain(versioned.slug);
            for (const key of [
              "appList",
              "deployedApp",
              "savedApp",
              "overview",
              "search",
              "deployedCall",
              "savedCall",
            ] as const)
              expect(
                traced(failing[key]),
                `${key}: with every app-host lookup failing, today's answer is byte for byte the one it gives with them working, each request's trace reference aside`,
              ).toBe(traced(working[key]));
          }).pipe(Effect.provide(McpClient.layer)),
        ),
      { timeout: 180_000 },
    );
  },
);
