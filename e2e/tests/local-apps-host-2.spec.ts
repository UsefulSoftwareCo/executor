import { expect, layer } from "@effect/vitest";
import { Config, Effect, Fiber, FileSystem, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target, driver } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { serverControl } from "../support/server-control.ts";
import { openapiToolsApp } from "../support/openapi-tools-app.ts";
import { otherOrigin, shopApi } from "../support/openapi-api.ts";
import { shopDocument } from "../support/openapi-document.ts";
import { Evidence } from "../support/evidence.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { legacyStorage } from "../support/legacy-storage.ts";
import { byteSink } from "../support/app-egress.ts";
import { packageTarball, registryInFront } from "../support/doctored-package.ts";
import { lockedNpmRegistry } from "../support/npm-registry.ts";
import { residentBytes } from "../support/host-processes.ts";
import { appsHostWorkerd } from "../support/apps-host-process.ts";
import { ownShippedSets } from "../support/shipped-sets.ts";
import { createServer as createHttpServer, type Server } from "node:http";
import {
  Deployed,
  Refused,
  Searched,
  Called,
  exampleFiles,
  shortcutApp,
  fixtureTarball,
  dependenciesSource,
  appWithDependencies,
  appAddress,
  approving,
} from "../support/local-apps-host-cases.ts";

layer(TestLive, { excludeTestServices: true })("Local app host", (it) => {
  it.effect(
    scenarios.localAppsHostCleanupRetryNotHurried.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Cleanup retry not hurried",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-cleanup-not-hurried");
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "aftercleanup", seconds: 15 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          yield* Effect.forEach(
            Array.from({ length: 28 }, (_, index) => index),
            () =>
              session
                .send(
                  "POST",
                  `/api/apps/${app.id}/database/query`,
                  { sql: "SELECT count(*) FROM runs" },
                  headers,
                )
                .pipe(Effect.andThen(Effect.sleep("5 seconds"))),
            { discard: true },
          );
          const Runs = Schema.Struct({
            runs: Schema.Array(Schema.Struct({ status: Schema.String, payload: Schema.Unknown })),
          });
          const ended = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map(
              (page) =>
                page.runs.find(
                  (run) => (run.payload as { id?: string } | null)?.id === "aftercleanup",
                )?.status ?? "not recorded",
            ),
          );
          const internal = yield* session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
            undefined,
            headers,
          );
          yield* evidence.json("reminder.json", { ended, internal: internal.body });
          const refusedCleanups = (
            (internal.body as { calls?: ReadonlyArray<{ name?: string | null }> }).calls ?? []
          ).filter((row) => row.name === "database cleanup failed").length;
          expect(
            refusedCleanups,
            "other work reaching the app while it is full does not bring the refused cleanup forward: it is tried about every 30 s",
          ).toBeGreaterThan(0);
          expect(refusedCleanups).toBeLessThanOrEqual(8);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 330_000 },
  );

  it.effect(
    scenarios.localAppsHostStatusCheckBacksOff.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Status check backs off",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-status-backs-off");
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "backoff", seconds: 2 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          yield* Effect.sleep("25 seconds");
          const Rows = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({ name: Schema.NullOr(Schema.String), startedAt: Schema.String }),
            ),
          });
          const page = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal`,
              undefined,
              headers,
            ),
            (response) => body(Rows, response),
          );
          const failed = page.calls
            .filter((row) => row.name === "status check failed")
            .map((row) => Date.parse(row.startedAt))
            .sort((a, b) => a - b);
          yield* evidence.json("status-check-failures.json", failed);
          expect(failed.length, "each failed status check leaves a row").toBeGreaterThanOrEqual(3);
          expect(failed.length, "and they are not one a second for 25 s").toBeLessThanOrEqual(6);
          const gaps = failed.slice(1).map((at, index) => at - (failed[index] ?? at));
          expect(
            gaps.every((gap, index) => index === 0 || gap >= (gaps[index - 1] ?? 0) - 250),
            `the host asks again later each time: ${JSON.stringify(gaps)}`,
          ).toBe(true);
          expect(gaps.at(-1) ?? 0, "by the end, seconds apart").toBeGreaterThanOrEqual(3_000);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostFailedPushKeepsSpans.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Failed push", files: yield* exampleFiles },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-failed-push");
          const added = yield* approving(client, "Add a note", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].add_note`,
              input: { text: "kept through a refused push" },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(added.structuredContent);
          const Calls = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({
                name: Schema.NullOr(Schema.String),
                trace: Schema.NullOr(Schema.String),
              }),
            ),
          });
          const traceId = yield* Effect.flatMap(
            session.send("GET", `/api/apps/${app.id}/records/calls?kind=tool`, undefined, headers),
            (response) => body(Calls, response),
          ).pipe(
            Effect.flatMap((page) => {
              const found = page.calls.find((call) => call.name === "add_note")?.trace;
              return found === undefined || found === null
                ? Effect.fail("no add_note row yet")
                : Effect.succeed(found);
            }),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
          );
          const Trace = Schema.Struct({
            spans: Schema.Array(Schema.Struct({ name: Schema.String })),
          });
          const spans = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/traces/${traceId}`,
              undefined,
              headers,
            ),
            (response) => body(Trace, response),
          ).pipe(
            Effect.map((trace) => trace.spans.map((span) => span.name)),
            Effect.flatMap((names) =>
              names.some((name) => name.includes("add_note"))
                ? Effect.succeed(names)
                : Effect.fail(names),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
            Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
          );
          yield* evidence.json("failed-push-spans.json", spans);
          expect(
            spans.some((name) => name.includes("add_note")),
            "the call's spans reach its trace although every telemetry push was refused",
          ).toBe(true);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostLateWakeKeepsRecords.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Late wake",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-late-wake");
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "late", seconds: 12 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          const Runs = Schema.Struct({
            runs: Schema.Array(
              Schema.Struct({ run: Schema.String, status: Schema.String, payload: Schema.Unknown }),
            ),
          });
          const status = Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map((page) =>
              page.runs.find((run) => (run.payload as { id?: string } | null)?.id === "late"),
            ),
          );
          const seen = yield* status.pipe(
            Effect.flatMap((current) =>
              current?.status === "completed"
                ? Effect.succeed(current)
                : Effect.fail(`the reminder is ${current?.status ?? "not recorded"}`),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
            Effect.orElseSucceed(() => undefined),
          );
          expect(
            seen?.status,
            "a wake's answer that comes after the host stopped waiting still records the run's end",
          ).toBe("completed");
          const Detail = Schema.Struct({
            steps: Schema.Array(Schema.Struct({ step: Schema.String })),
          });
          const detail = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs/${encodeURIComponent(seen?.run ?? "")}`,
              undefined,
              headers,
            ),
            (response) => body(Detail, response),
          );
          yield* evidence.json("late-wake.json", { seen, steps: detail.steps });
          expect(
            detail.steps.map((step) => step.step),
            "and the step that ran inside that wake is recorded",
          ).toContain("finished");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostLateSettleKeepsRecords.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Late settle",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-late-settle");
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "late", seconds: 600 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          const Runs = Schema.Struct({
            runs: Schema.Array(Schema.Struct({ status: Schema.String, payload: Schema.Unknown })),
          });
          const status = Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map(
              (page) =>
                page.runs.find((run) => (run.payload as { id?: string } | null)?.id === "late")
                  ?.status,
            ),
          );
          const seen = yield* status.pipe(
            Effect.flatMap((current) =>
              current === "sleeping"
                ? Effect.succeed(current)
                : Effect.fail(`the reminder is ${current ?? "not recorded"}`),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
            Effect.orElseSucceed(() => "never recorded asleep"),
          );
          yield* evidence.json("late-settle.json", { seen });
          expect(
            seen,
            "a status answer that comes after the host stopped waiting still records the run",
          ).toBe("sleeping");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostWakeNotSet.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Wake not set",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-wake-not-set");
          const asked = Date.now();
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "unset", seconds: 20 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          const Runs = Schema.Struct({
            runs: Schema.Array(Schema.Struct({ status: Schema.String, payload: Schema.Unknown })),
          });
          const reminder = Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map(
              (page) =>
                page.runs.find((run) => (run.payload as { id?: string } | null)?.id === "unset")
                  ?.status,
            ),
          );
          const Rows = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({ name: Schema.NullOr(Schema.String), outcome: Schema.String }),
            ),
          });
          const rows = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal`,
              undefined,
              headers,
            ),
            (response) => body(Rows, response),
          ).pipe(
            Effect.flatMap((page) =>
              page.calls.some((row) => row.name === "wake not set")
                ? Effect.succeed(page.calls)
                : Effect.fail(new Error("the host has not recorded the alarms it could not set")),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 120 }),
          );
          yield* evidence.json("internal-rows.json", rows);
          const ended = yield* reminder.pipe(
            Effect.flatMap((status) =>
              status === "completed"
                ? Effect.succeed(status)
                : Effect.fail(new Error(`The reminder is ${status ?? "not recorded"}`)),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 40 }),
            Effect.orElseSucceed(() => "never woke"),
          );
          const tookMs = Date.now() - asked;
          expect(ended, "the reminder wakes although every alarm write is failing").toBe(
            "completed",
          );
          expect(
            tookMs,
            "on time: its 20 s sleep, not left waiting for something else to reach the app",
          ).toBeLessThan(45_000);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventOnce.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Event once",
              files: yield* readAppDirectory("packages/apps-next/test-apps/events"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-event-once");
          const announce = (label: string, id: string, number: number) =>
            approving(client, label, "call", {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].announce`,
                input: { repo: "acme/api", number, title: `Issue ${number}`, fail: false, id },
              },
            }).pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(Called)(result.structuredContent),
              ),
            );
          yield* announce("Emit an event", "same", 1);
          yield* announce("Emit it again with the same id", "same", 2);
          yield* announce("Emit a second event with a new id", "later", 3);
          const stored = legacyStorage([
            {
              sql: `SELECT event_id AS id, count(*)::int AS rows FROM executor_events
                WHERE app = $1 AND name = $2 GROUP BY event_id ORDER BY event_id`,
              params: [app.id, "issue.opened"],
            },
          ]).pipe(
            Effect.tap(() => serverControl("start")),
            Effect.map((results) => results[0] ?? []),
          );
          let rows = yield* stored;
          for (let attempt = 1; attempt < 10 && rows.length < 2; attempt++) {
            yield* Effect.sleep("2 seconds");
            rows = yield* stored;
          }
          yield* evidence.json("executor-events.json", rows);
          expect(rows, "each id reaches the event store once").toEqual([
            { id: "later", rows: 1 },
            { id: "same", rows: 1 },
          ]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(scenarios.localAppsEventSubscribeRefusedAtAppAddress.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Address events ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { McpProtocol, McpServer } from "effect/ai";
export const access = Access.declare({ public: ["/mcp"] });
export const app = McpServer.layerHttpRequestScoped({
  name: "open-mcp",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const answer = yield* appAddress(
          target.metadata.origin,
          app.id,
          "/mcp",
          {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "events/subscribe",
          },
          {
            method: "POST",
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 7,
                method: "events/subscribe",
                params: {
                  name: "issue.opened",
                  delivery: {
                    mode: "webhook",
                    url: "https://example.com/hook",
                    secret: "s".repeat(32),
                  },
                },
              }),
            ),
          },
        );
        const text = Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString();
        const Rows = Schema.Struct({
          calls: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
        });
        const rows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?limit=100`, undefined, headers),
          (response) => body(Rows, response),
        );
        yield* evidence.json("address-subscribe.json", { status: answer.status, text, rows });
        expect(text, "the subscribe is refused, naming Executor's endpoint").toContain(
          "Subscribe through Executor's MCP endpoint",
        );
        expect(text).toContain('"id":7');
        expect(
          rows.calls.filter((row) => (row.name ?? "").includes("events/subscribe")),
          "the app never received the subscribe",
        ).toEqual([]);
      }),
    ),
  );

  it.effect(
    scenarios.localAppsEventFromOutgoingBuildKept.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const emitting = [
            manifest,
            {
              path: "index.ts",
              content: `import { Access, McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/emit"] });
export const Noted = McpServer.event("noted", {
  description: "Something was noted.",
  payload: Schema.Struct({ n: Schema.Number }),
  filters: [],
});
const Mcp = McpServer.events(Noted).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "outgoing",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
const Emit = HttpRouter.add(
  "GET",
  "/emit",
  Effect.as(Noted.emit({ n: 1 }, { id: "noted-1" }).pipe(Effect.orDie), HttpServerResponse.text("emitted")),
);
export const app = Layer.mergeAll(Mcp, Emit);
`,
            },
          ];
          const without = [
            manifest,
            {
              path: "index.ts",
              content: `import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
            },
          ];
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Outgoing events ${crypto.randomUUID().slice(0, 8)}`,
              files: emitting,
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const emitted = yield* appAddress(target.metadata.origin, app.id, "/emit");
          expect(
            emitted.chunks.map((chunk) => chunk.text).join(""),
            "the first version emits its event",
          ).toBe("emitted");
          const Outbox = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Number)) });
          const outbox = Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT count(*) FROM apps_event_outbox" },
              headers,
            ),
            (response) => body(Outbox, response),
          ).pipe(Effect.map((rows) => rows.rows[0]?.[0] ?? 0));
          yield* Effect.sleep("3 seconds");
          const waiting = yield* outbox;
          const redeployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files: without },
            headers,
          );
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          yield* Effect.sleep("25 seconds");
          const left = yield* outbox;
          const stored = yield* legacyStorage([
            {
              sql: `SELECT event_id AS id FROM executor_events WHERE app = $1 AND name = $2`,
              params: [app.id, "noted"],
            },
          ]).pipe(
            Effect.tap(() => serverControl("start")),
            Effect.map((results) =>
              (results[0] ?? []).map((row) => String((row as { id: unknown }).id)),
            ),
          );
          yield* evidence.json("outgoing-events.json", { waiting, left, stored });
          expect(
            waiting,
            "the event waits in the outbox while its handoffs are refused, before the redeploy",
          ).toBe(1);
          expect(
            stored,
            "an event the outgoing version emitted and declared is kept once handed over, though the version now active no longer declares it",
          ).toEqual(["noted-1"]);
          expect(left, "and it leaves the outbox once kept").toBe(0);
        }),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventHeldPastEarlierRecord.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const migration = {
            path: "migrations/0001_runs.sql",
            content: "CREATE TABLE runs (slot INTEGER NOT NULL, at INTEGER NOT NULL)",
          };
          const plain = (word: string) => [
            manifest,
            migration,
            {
              path: "index.ts",
              content: `import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = HttpRouter.add("GET", "/word", Effect.succeed(HttpServerResponse.text(${JSON.stringify(word)})));
`,
            },
          ];
          const emitting = [
            manifest,
            migration,
            {
              path: "index.ts",
              content: `import { McpServer } from "apps";
import { Cron, DateTime, Effect, Layer, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
export const Shipped = McpServer.event("order.shipped", {
  description: "An order was shipped.",
  payload: Schema.Struct({ slot: Schema.Number }),
  filters: [],
});
const Mcp = McpServer.events(Shipped).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "held-past-earlier",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
const Every = ClusterCron.make({
  name: "every-second",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = DateTime.toEpochMillis(yield* ClusterCron.CurrentScheduledTime);
    yield* sql\`INSERT INTO runs (slot, at) VALUES (\${slot}, \${Date.now()})\`;
    yield* Shipped.emit({ slot }, { id: String(slot) });
  }).pipe(Effect.orDie),
});
export const app = Layer.mergeAll(Every, Mcp);
`,
            },
          ];
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `Held past earlier ${crypto.randomUUID().slice(0, 8)}`,
              files: plain("first"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const redeploy = (files: typeof emitting) =>
            session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", app: app.id, files },
              headers,
            );
          const earlier = yield* Effect.forkChild(redeploy(plain("second")));
          yield* Effect.sleep("1 second");
          const later = yield* redeploy(emitting);
          const earlierAnswer = yield* Fiber.join(earlier);
          const recordedAt = Date.now();
          yield* Effect.sleep("4 seconds");
          const readAt = Date.now();
          const Rows = Schema.Struct({
            rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
          });
          const runs = (yield* body(
            Rows,
            yield* session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT slot, at FROM runs ORDER BY slot" },
              headers,
            ),
          )).rows.map(([slot, at]) => ({ slot, at }));
          const stored = yield* legacyStorage([
            {
              sql: `SELECT event_id AS id FROM executor_events WHERE app = $1 AND name = $2`,
              params: [app.id, "order.shipped"],
            },
          ]).pipe(
            Effect.tap(() => serverControl("start")),
            Effect.map((results) =>
              (results[0] ?? []).map((row) => String((row as { id: unknown }).id)),
            ),
          );
          const beforeRecord = runs.filter((run) => run.at < recordedAt);
          const lost = runs.filter(
            (run) => run.at < readAt - 2_000 && !stored.includes(String(run.slot)),
          );
          yield* evidence.json("held-past-earlier.json", {
            earlier: earlierAnswer.status,
            later: later.status,
            recordedAt,
            runs,
            stored,
            lost,
          });
          expect(earlierAnswer.status, JSON.stringify(earlierAnswer.body)).toBe(200);
          expect(later.status, JSON.stringify(later.body)).toBe(200);
          expect(
            beforeRecord.length,
            "the later version ran its job before Executor recorded it",
          ).toBeGreaterThan(1);
          expect(
            lost,
            "the earlier deploy's record does not release the later version's held events: every event it emitted is kept",
          ).toEqual([]);
        }),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventFromFirstWakeKept.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const migration = {
            path: "migrations/0001_runs.sql",
            content: "CREATE TABLE runs (slot INTEGER NOT NULL, at INTEGER NOT NULL)",
          };
          const before = [
            manifest,
            migration,
            {
              path: "index.ts",
              content: `import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
            },
          ];
          const after = [
            manifest,
            migration,
            {
              path: "index.ts",
              content: `import { McpServer } from "apps";
import { Cron, DateTime, Effect, Layer, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
export const Closed = McpServer.event("issue.closed", {
  description: "An issue was closed.",
  payload: Schema.Struct({ slot: Schema.Number }),
  filters: [],
});
const Mcp = McpServer.events(Closed).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "first-wake",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
const Every = ClusterCron.make({
  name: "every-second",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = DateTime.toEpochMillis(yield* ClusterCron.CurrentScheduledTime);
    yield* sql\`INSERT INTO runs (slot, at) VALUES (\${slot}, \${Date.now()})\`;
    yield* Closed.emit({ slot }, { id: String(slot) });
  }).pipe(Effect.orDie),
});
export const app = Layer.mergeAll(Every, Mcp);
`,
            },
          ];
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: `First wake ${crypto.randomUUID().slice(0, 8)}`,
              files: before,
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const redeployStarted = Date.now();
          const redeployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files: after },
            headers,
          );
          const recordedAt = Date.now();
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          yield* Effect.sleep("4 seconds");
          const readAt = Date.now();
          const Rows = Schema.Struct({
            rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
          });
          const runs = (yield* body(
            Rows,
            yield* session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT slot, at FROM runs ORDER BY slot" },
              headers,
            ),
          )).rows.map(([slot, at]) => ({ slot, at }));
          const stored = yield* legacyStorage([
            {
              sql: `SELECT event_id AS id FROM executor_events WHERE app = $1 AND name = $2`,
              params: [app.id, "issue.closed"],
            },
          ]).pipe(
            Effect.tap(() => serverControl("start")),
            Effect.map((results) =>
              (results[0] ?? []).map((row) => String((row as { id: unknown }).id)),
            ),
          );
          const beforeRecord = runs.filter(
            (run) => run.at >= redeployStarted && run.at < recordedAt,
          );
          const lost = runs.filter(
            (run) => run.at < readAt - 2_000 && !stored.includes(String(run.slot)),
          );
          yield* evidence.json("first-wake-events.json", {
            redeployStarted,
            recordedAt,
            runs,
            stored,
            beforeRecord,
            lost,
          });
          expect(
            beforeRecord.length,
            "the new version ran its job before Executor recorded it",
          ).toBeGreaterThan(1);
          expect(
            lost,
            "every event the new version emitted is kept, those of its first wakes included",
          ).toEqual([]);
        }),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventsRefusedSentAgain.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Events refused once",
              files: yield* readAppDirectory("packages/apps-next/test-apps/events"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-events-refused");
          const announce = (label: string, id: string, number: number) =>
            approving(client, label, "call", {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].announce`,
                input: { repo: "acme/api", number, title: `Issue ${number}`, fail: false, id },
              },
            }).pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(Called)(result.structuredContent),
              ),
            );
          yield* announce("Emit an event the host's first handoff fails", "refused-once", 1);
          yield* Effect.sleep("40 seconds");
          const Outbox = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Number)) });
          const left = yield* Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT count(*) FROM apps_event_outbox" },
              headers,
            ),
            (response) => body(Outbox, response),
          );
          yield* evidence.json("outbox.json", left);
          expect(
            left.rows[0]?.[0],
            "an event whose handoff to Executor was refused is handed over again by itself, with nothing else reaching the app",
          ).toBe(0);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventsRefusedSentAgainWhileIdle.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Events refused once while idle",
              files: yield* readAppDirectory("packages/apps-next/test-apps/events"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-events-refused-idle");
          const announce = (label: string, id: string, number: number) =>
            approving(client, label, "call", {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].announce`,
                input: { repo: "acme/api", number, title: `Issue ${number}`, fail: false, id },
              },
            }).pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(Called)(result.structuredContent),
              ),
            );
          yield* announce("Emit an event the host's first handoff fails", "refused-once", 1);
          yield* Effect.sleep("50 seconds");
          const Outbox = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Number)) });
          const left = yield* Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT count(*) FROM apps_event_outbox" },
              headers,
            ),
            (response) => body(Outbox, response),
          );
          yield* evidence.json("outbox.json", left);
          expect(
            left.rows[0]?.[0],
            "an event whose handoff to Executor was refused is handed over again by itself, with nothing else reaching the app",
          ).toBe(0);
          const Internal = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({
                name: Schema.NullOr(Schema.String),
                error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
              }),
            ),
          });
          const internal = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
              undefined,
              headers,
            ),
            (response) => body(Internal, response),
          );
          yield* evidence.json("internal-rows.json", internal.calls);
          expect(
            internal.calls
              .filter((row) => row.name === "events not handed over")
              .map((row) => row.error?.tag),
            "and the app's records say each time that its events were not handed over",
          ).toEqual(["EventsNotHandedOver", "EventsNotHandedOver"]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsEventsDroppedRecorded.title,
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
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Events dropped recorded",
              files: yield* readAppDirectory("packages/apps-next/test-apps/events"),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-events-dropped");
          const announce = (label: string, id: string, number: number) =>
            approving(client, label, "call", {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].announce`,
                input: { repo: "acme/api", number, title: `Issue ${number}`, fail: false, id },
              },
            }).pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(Called)(result.structuredContent),
              ),
            );
          yield* announce("Emit an event", "dropped-report", 1);
          const Internal = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({
                name: Schema.NullOr(Schema.String),
                error: Schema.NullOr(
                  Schema.Struct({
                    tag: Schema.NullOr(Schema.String),
                    message: Schema.NullOr(Schema.String),
                  }),
                ),
              }),
            ),
          });
          const dropped = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
              undefined,
              headers,
            ),
            (response) => body(Internal, response),
          ).pipe(
            Effect.map((page) => page.calls.filter((row) => row.name === "events dropped")),
            Effect.flatMap((rows) =>
              rows.length > 0
                ? Effect.succeed(rows)
                : Effect.fail(new Error("no dropped events recorded yet")),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
            Effect.orElseSucceed(() => []),
          );
          yield* evidence.json("events-dropped.json", dropped);
          expect(
            dropped.map((row) => row.error?.tag),
            "events the app dropped from its outbox, untaken after three days, are recorded once in the app's records",
          ).toEqual(["EventsDropped"]);
          expect(dropped[0]?.error?.message).toContain("3 of the app's events were dropped");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostShippedOpenapi.title,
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
          const { directory: shipped, supported: published } =
            yield* ownShippedSets("shipped-openapi");
          yield* evidence.json("published.json", published);
          yield* serverControl("stop");
          yield* serverControl("environment", 200, {
            EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: `${shipped}/vendor`,
            EXECUTOR_NPM_REGISTRY: "http://127.0.0.1:9",
          });
          yield* serverControl("start");
          const elsewhere = yield* otherOrigin;
          const shop = yield* shopApi(`${elsewhere.url}/stolen`, shopDocument);
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Shipped OpenAPI",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "shipped-openapi",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                openapiToolsApp(shop.url),
              ],
            },
            headers,
          );
          yield* evidence.json("deploy.json", created.body);
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const connection = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* session.send(
              "POST",
              "/v1/account-connections",
              { owner: "local", target: { app: app.id, requirement: "stripe", scope: "app" } },
              headers,
            ),
          );
          const submitted = yield* session.send(
            "POST",
            "/v1/account-connections/submit",
            {
              connection: connection.id,
              owner: "local",
              method: "key",
              label: "Stripe",
              fields: { api_key: shop.token },
            },
            headers,
          );
          expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-shipped-openapi");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const found = yield* Schema.decodeUnknownEffect(Searched)(
            (yield* approving(client, "Search the shipped OpenAPI tools", "search", {
              namespace: app.slug,
              query: "",
              limit: 100,
            })).structuredContent,
          );
          expect(found.items.map((item) => item.path).toSorted()).toEqual(
            ["stripe.GetAway", "stripe.GetCustomers", "stripe.PostRefunds"].map(path).toSorted(),
          );
          const listed = yield* approving(client, "Call the GET", "call", {
            calls: { path: path("stripe.GetCustomers"), input: { query: { limit: 2 } } },
          });
          yield* evidence.json("call.json", listed.structuredContent);
          expect(JSON.stringify(listed.structuredContent)).toContain("cus_1");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.localAppsHostShippedBothSubpaths.title,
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
          const { directory: shipped, supported: published } =
            yield* ownShippedSets("shipped-both-subpaths");
          yield* evidence.json("published.json", published);
          yield* serverControl("stop");
          yield* serverControl("environment", 200, {
            EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: `${shipped}/vendor`,
            EXECUTOR_NPM_REGISTRY: "http://127.0.0.1:9",
          });
          yield* serverControl("start");
          const elsewhere = yield* otherOrigin;
          const shop = yield* shopApi(`${elsewhere.url}/stolen`, shopDocument);
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Shipped OpenAPI and GraphQL",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "shipped-both-subpaths",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                {
                  ...openapiToolsApp(shop.url),
                  content: `${openapiToolsApp(shop.url).content}import * as GraphQl from "apps/graphql";
export const graphqlTimeoutMs = GraphQl.TIMEOUT_MS;
`,
                },
              ],
            },
            headers,
          );
          yield* evidence.json("deploy.json", created.body);
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const connection = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* session.send(
              "POST",
              "/v1/account-connections",
              { owner: "local", target: { app: app.id, requirement: "stripe", scope: "app" } },
              headers,
            ),
          );
          const submitted = yield* session.send(
            "POST",
            "/v1/account-connections/submit",
            {
              connection: connection.id,
              owner: "local",
              method: "key",
              label: "Stripe",
              fields: { api_key: shop.token },
            },
            headers,
          );
          expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-shipped-both-subpaths");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const found = yield* Schema.decodeUnknownEffect(Searched)(
            (yield* approving(client, "Search the shipped OpenAPI tools", "search", {
              namespace: app.slug,
              query: "",
              limit: 100,
            })).structuredContent,
          );
          expect(found.items.map((item) => item.path).toSorted()).toEqual(
            ["stripe.GetAway", "stripe.GetCustomers", "stripe.PostRefunds"].map(path).toSorted(),
          );
          const listed = yield* approving(client, "Call the GET", "call", {
            calls: { path: path("stripe.GetCustomers"), input: { query: { limit: 2 } } },
          });
          yield* evidence.json("call.json", listed.structuredContent);
          expect(JSON.stringify(listed.structuredContent)).toContain("cus_1");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.localAppsHostShippedShortcut.title,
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
          const { directory: shipped, supported: published } =
            yield* ownShippedSets("shipped-shortcut");
          yield* evidence.json("published.json", published);
          const unreachable = "http://127.0.0.1:9";
          yield* serverControl("stop");
          yield* serverControl("environment", 200, {
            EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: `${shipped}/vendor`,
            EXECUTOR_NPM_REGISTRY: unreachable,
          });
          yield* serverControl("start");
          const deploy = (name: string, files: ReturnType<typeof shortcutApp>) =>
            session.send("POST", "/v1/apps/deploy", { owner: "local", name, files }, headers);

          const matching = yield* deploy("Shipped shortcut", shortcutApp());
          yield* evidence.json("matching-deploy.json", matching.body);
          expect(matching.status, JSON.stringify(matching.body)).toBe(200);
          const app = (yield* body(Deployed, matching)).app;
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-shortcut");
          const answered = yield* approving(client, "The app's own effect", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].version`, input: {} },
          });
          const called = yield* Schema.decodeUnknownEffect(Called)(answered.structuredContent);
          expect(called.execution.value.value, "the app runs the shipped effect").toBe("4.1.6");

          const locked = yield* deploy("Locked to another sqlite", shortcutApp("4.1.5"));
          yield* evidence.json("locked-deploy.json", locked.body);
          expect(locked.status).toBe(422);
          const refused = (yield* body(Refused, locked)).message;
          expect(refused).toContain(
            "This host ships @effect/sql-sqlite-do 4.1.6 and effect 4.1.6 for apps 2.0.0-next.4",
          );
          expect(refused).toContain(
            "the app's bun.lock pins effect 4.1.6 and @effect/sql-sqlite-do 4.1.5",
          );
          expect(refused).toContain(unreachable);

          const upstream = yield* Config.String("E2E_NPM_REGISTRY");
          const upstreamBase = upstream.endsWith("/") ? upstream : `${upstream}/`;
          const hits: Array<string> = [];
          const fixtures: Record<
            string,
            { readonly manifest: Record<string, unknown>; readonly unpackedSize: number }
          > = {
            "huge-pkg": {
              manifest: { name: "huge-pkg", version: "1.0.0" },
              unpackedSize: 300 * 1024 * 1024,
            },
            "old-effect-user": {
              manifest: {
                name: "old-effect-user",
                version: "1.0.0",
                dependencies: { effect: "^3.0.0" },
              },
              unpackedSize: 1024,
            },
          };
          const fixtureRegistry: Server = createHttpServer((request, response) => {
            const path = (request.url ?? "/").replace(/\/{2,}/gu, "/");
            hits.push(path);
            const name = decodeURIComponent(path.slice(1)).split("/-/")[0] ?? "";
            if (name === "effect" || name.startsWith("@effect/")) {
              response.statusCode = 404;
              response.end();
              return;
            }
            const fixture = fixtures[name];
            if (fixture !== undefined) {
              if (path.includes("/-/")) {
                response.end(fixtureTarball(fixture.manifest));
                return;
              }
              response.setHeader("content-type", "application/json");
              response.end(
                JSON.stringify({
                  name,
                  "dist-tags": { latest: "1.0.0" },
                  versions: {
                    "1.0.0": {
                      ...fixture.manifest,
                      dist: {
                        tarball: `${fixtureOrigin}${name}/-/${name}-1.0.0.tgz`,
                        unpackedSize: fixture.unpackedSize,
                      },
                    },
                  },
                }),
              );
              return;
            }
            void fetch(`${upstreamBase}${path.slice(1)}`, {
              headers: { accept: request.headers.accept ?? "application/json" },
            }).then(
              (answer) => {
                response.statusCode = answer.status;
                const type = answer.headers.get("content-type") ?? "";
                response.setHeader("content-type", type);
                return type.includes("json")
                  ? answer
                      .text()
                      .then((text) => response.end(text.replaceAll(upstreamBase, fixtureOrigin)))
                  : answer.arrayBuffer().then((bytes) => response.end(Buffer.from(bytes)));
              },
              () => {
                response.statusCode = 502;
                response.end();
              },
            );
          });
          const fixturePort = yield* Effect.acquireRelease(
            driver(
              "start the fixture registry",
              () =>
                new Promise<number>((resolve, reject) => {
                  fixtureRegistry.once("error", reject);
                  fixtureRegistry.listen(0, "127.0.0.1", () => {
                    const address = fixtureRegistry.address();
                    return address === null || typeof address === "string"
                      ? reject(new Error("The fixture registry has no port"))
                      : resolve(address.port);
                  });
                }),
            ),
            () => Effect.sync(() => fixtureRegistry.close()),
          );
          const fixtureOrigin = `http://127.0.0.1:${fixturePort}/`;
          yield* serverControl("stop");
          yield* serverControl("environment", 200, {
            EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: `${shipped}/vendor`,
            EXECUTOR_NPM_REGISTRY: fixtureOrigin,
          });
          yield* serverControl("start");

          const withOthers = yield* deploy(
            "Covered and three others",
            appWithDependencies(
              { ms: "2.1.3", nanoid: "3.3.20", picocolors: "1.1.1" },
              dependenciesSource,
            ),
          );
          yield* evidence.json("with-dependencies-deploy.json", {
            status: withOthers.status,
            body: withOthers.body,
            hits,
          });
          expect(withOthers.status, JSON.stringify(withOthers.body)).toBe(200);
          expect(
            hits.filter((hit) => /^\/(?:effect|@effect)/u.test(decodeURIComponent(hit))),
            "the covered packages were never asked for",
          ).toEqual([]);
          const othersApp = (yield* body(Deployed, withOthers)).app;
          yield* Effect.addFinalizer(() =>
            session
              .send("DELETE", `/v1/apps/${othersApp.id}`, undefined, headers)
              .pipe(Effect.orDie),
          );
          const othersClient = yield* mcp.connect(
            target.apiKey,
            "local-apps-host-with-dependencies",
          );
          const othersAnswer = yield* approving(othersClient, "The app with dependencies", "call", {
            calls: { path: `tools[${JSON.stringify(othersApp.slug)}].version`, input: {} },
          });
          const othersCalled = yield* Schema.decodeUnknownEffect(Called)(
            othersAnswer.structuredContent,
          );
          expect(
            othersCalled.execution.value.value,
            "effect from the set, the others installed",
          ).toBe("4.1.6 7200000 21 true");

          const huge = yield* deploy(
            "Dependencies too large",
            appWithDependencies({ "huge-pkg": "1.0.0" }),
          );
          yield* evidence.json("huge-deploy.json", { status: huge.status, body: huge.body });
          expect(huge.status).toBe(422);
          const tooLarge = (yield* body(Refused, huge)).message;
          expect(tooLarge).toMatch(/unpack to \d+ MB against the \d+ MB a build here may hold/u);
          expect(tooLarge).toContain("huge-pkg@1.0.0 (300 MB)");
          expect(
            hits.filter((hit) => hit.includes("huge-pkg/-/")),
            "nothing was fetched",
          ).toEqual([]);

          const conflicting = yield* deploy(
            "A dependency that needs another effect",
            appWithDependencies({ "old-effect-user": "1.0.0" }),
          );
          yield* evidence.json("conflict-deploy.json", {
            status: conflicting.status,
            body: conflicting.body,
          });
          expect(conflicting.status).toBe(422);
          expect((yield* body(Refused, conflicting)).message).toContain(
            "old-effect-user@1.0.0 needs effect ^3.0.0",
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(scenarios.localAppsHostShippedVendorSets.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const store = `${target.directory}/data/apps-host/vendor`;
        const deploy = (name: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: (yield* exampleFiles).filter((file) => !file.path.startsWith("ui/")),
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const deployed = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers)
                .pipe(Effect.orDie),
            );
            return deployed.app;
          });
        const sets = Effect.map(fs.readDirectory(store), (names) =>
          names.filter((name) => /^[0-9a-f]{64}\.json$/u.test(name)).sort(),
        );
        const builds = Effect.map(
          fs.readFileString(`${target.directory}/server.log`),
          (log) =>
            log
              .split("\n")
              .filter((line) => line.includes("A vendor set was built during a deploy")).length,
        );
        const nothingShipped = `${target.directory}/shipped-nothing`;
        yield* fs.makeDirectory(nothingShipped, { recursive: true });
        yield* serverControl("stop");
        yield* serverControl("environment", 200, {
          EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: nothingShipped,
        });
        yield* serverControl("start");
        const first = yield* deploy("Shipped sets one");
        const [pairA] = yield* sets;
        expect(
          pairA,
          "the first deploy built its pair's set into the instance's store",
        ).toBeDefined();
        expect(yield* builds).toBe(1);

        const pairB = `${"b".repeat(64)}.json`;
        const upgrade = `${target.directory}/shipped-upgrade`;
        yield* fs.makeDirectory(upgrade, { recursive: true });
        yield* fs.writeFileString(`${upgrade}/${pairB}`, "{}");
        yield* serverControl("stop");
        yield* serverControl("environment", 200, {
          EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: upgrade,
        });
        yield* serverControl("start");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-shipped");
        const listed = yield* approving(client, "List notes after the upgrade", "call", {
          calls: { path: `tools[${JSON.stringify(first.slug)}].list_notes`, input: {} },
        });
        yield* Schema.decodeUnknownEffect(Called)(listed.structuredContent);
        const afterUpgrade = yield* sets;
        expect(
          afterUpgrade,
          "the kept version's set stays, and the release's set is added",
        ).toEqual([pairA!, pairB].sort());
        expect(yield* builds, "the kept version started without building anything").toBe(1);

        const shipped = `${target.directory}/shipped-release`;
        yield* fs.makeDirectory(shipped, { recursive: true });
        yield* serverControl("stop");
        yield* fs.copyFile(`${store}/${pairA!}`, `${shipped}/${pairA!}`);
        yield* fs.remove(`${store}/${pairA!}`);
        yield* serverControl("environment", 200, {
          EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: shipped,
        });
        yield* serverControl("start");
        yield* deploy("Shipped sets two");
        yield* evidence.json("shipped-vendor-sets.json", {
          pairA,
          afterUpgrade,
          final: yield* sets,
          builds: yield* builds,
        });
        expect(yield* builds, "a deploy whose pair the release ships builds nothing").toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostOutboundUpload.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const sink = yield* byteSink;
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const megabytes = 100;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Outbound upload",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/upload"] });
const chunk = new Uint8Array(1024 * 1024).fill(97);
export const app = HttpRouter.add(
  "POST",
  "/upload",
  Effect.promise(async () => {
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent === ${megabytes}) return controller.close();
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const answer = await fetch(${JSON.stringify(sink.origin)} + "/sink", { method: "POST", body, duplex: "half" });
    return HttpServerResponse.text(await answer.text());
  }),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const pid = yield* appsHostWorkerd(target.directory);
        const rss = residentBytes(pid);
        const before = yield* rss;
        let peak = before;
        const sampling = yield* Effect.forkChild(
          Effect.forever(
            Effect.flatMap(rss, (now) =>
              Effect.sync(() => {
                peak = Math.max(peak, now);
              }),
            ).pipe(Effect.andThen(Effect.sleep("100 millis"))),
          ),
        );
        const answer = yield* appAddress(
          target.metadata.origin,
          app.id,
          "/upload",
          {},
          {
            method: "POST",
            body: new Uint8Array(0),
          },
        );
        yield* Fiber.interrupt(sampling);
        const text = answer.chunks.map((chunk) => chunk.text).join("");
        const grewBy = peak - before;
        yield* evidence.json("outbound-upload.json", {
          status: answer.status,
          text,
          received: sink.received(),
          beforeBytes: before,
          peakBytes: peak,
          grewByBytes: grewBy,
        });
        yield* Effect.logInfo("The 100 MiB outbound upload's measurement", {
          beforeMiB: Math.round(before / 1024 / 1024),
          peakMiB: Math.round(peak / 1024 / 1024),
          grewByMiB: Math.round(grewBy / 1024 / 1024),
        });
        expect(answer.status, text).toBe(200);
        expect(sink.received()).toBe(megabytes * 1024 * 1024);
        expect(
          grewBy,
          "the upload streams through the app host instead of being kept whole",
        ).toBeLessThan((megabytes * 1024 * 1024) / 2);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostControlBursts.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Control bursts", files: yield* exampleFiles },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const rounds = yield* Effect.forEach(
          Array.from({ length: 60 }, (_, index) => index),
          (index) =>
            Effect.gen(function* () {
              const set = yield* session.send(
                "PUT",
                `/dashboard/api/apps-host/apps/${app.id}/settings/WEBHOOK_SECRET`,
                { value: `secret-${index}` },
                headers,
              );
              const read = yield* session.send(
                "GET",
                `/api/apps/${app.id}/records/calls?kind=request`,
                undefined,
                headers,
              );
              return {
                index,
                set: set.status,
                read: read.status,
                body: read.status === 200 ? null : read.body,
              };
            }),
          { concurrency: 3 },
        );
        const failed = rounds.filter((round) => round.set !== 200 || round.read !== 200);
        yield* evidence.json("control-bursts.json", { failed });
        expect(failed).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRedeployAfterIdle.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (routes: ReadonlyArray<string>) => ({
          path: "index.ts",
          content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ${JSON.stringify(routes)} });
export const app = Layer.mergeAll(${routes
            .map(
              (route) =>
                `HttpRouter.add("GET", ${JSON.stringify(route)}, Effect.succeed(HttpServerResponse.text(${JSON.stringify(route)})))`,
            )
            .join(", ")});
`,
        });
        const deploy = (
          where: { readonly name: string } | { readonly app: string },
          routes: ReadonlyArray<string>,
        ) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", ...where, files: [manifest, version(routes)] },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            return (yield* body(Deployed, created)).app;
          });
        const get = (app: string, route: string) =>
          appAddress(target.metadata.origin, app, route).pipe(
            Effect.map((answer) => ({
              status: answer.status,
              text: answer.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const app = yield* deploy({ name: "Redeploy after idle" }, ["/first"]);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const first = yield* get(app.id, "/first");
        expect(first, "the first version answers its route").toEqual({
          status: 200,
          text: "/first",
        });
        yield* Effect.sleep("15 seconds");
        yield* deploy({ app: app.id }, ["/first", "/second"]);
        const second = yield* get(app.id, "/second");
        yield* evidence.json("redeploy-after-idle.json", { first, second });
        expect(
          second,
          "after the host sat idle, the redeployed version's new route answers: the new build runs, not the earlier one",
        ).toEqual({ status: 200, text: "/second" });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostUnreadBody.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Unread bodies",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/ignore"] });
export const app = HttpRouter.add("POST", "/ignore", Effect.succeed(HttpServerResponse.text("ignored")));
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const payload = new TextEncoder().encode(JSON.stringify({ text: "x".repeat(4_000) }));
        const answers = yield* Effect.forEach(
          Array.from({ length: 200 }, (_, index) => index),
          () =>
            appAddress(
              target.metadata.origin,
              app.id,
              "/ignore",
              { "content-type": "application/json" },
              { method: "POST", body: payload },
            ).pipe(
              Effect.map((answer) => ({
                status: answer.status,
                text: answer.chunks.map((chunk) => chunk.text).join(""),
              })),
            ),
          { concurrency: 10 },
        );
        const failed = answers.filter(
          (answer) => answer.status !== 200 || answer.text !== "ignored",
        );
        yield* evidence.json("unread-body.json", {
          failed: failed.length,
          sample: failed.slice(0, 5),
        });
        expect(failed).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostSharedBuildId.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = (word: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/who"] });
export const app = HttpRouter.add("GET", "/who", Effect.succeed(HttpServerResponse.text(${JSON.stringify(word)})));
`,
          },
        ];
        const deploy = (name: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files: files(name) },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const deployed = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers)
                .pipe(Effect.orDie),
            );
            return deployed.app.id;
          });
        const who = (app: string) =>
          Effect.map(appAddress(target.metadata.origin, app, "/who"), (answer) => ({
            status: answer.status,
            text: answer.chunks.map((chunk) => chunk.text).join(""),
          }));
        const first = yield* deploy("first");
        const firstAnswer = yield* who(first);
        const second = yield* deploy("second");
        const secondAnswer = yield* who(second);
        yield* evidence.json("shared-build-id.json", { firstAnswer, secondAnswer });
        expect(firstAnswer).toEqual({ status: 200, text: "first" });
        expect(secondAnswer, "the second app runs its own code, not the first's").toEqual({
          status: 200,
          text: "second",
        });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostLockedEffectRefused.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const [manifest, source] = shortcutApp();
        if (manifest === undefined || source === undefined)
          return yield* Effect.die(new Error("The shortcut app has no package.json or index.ts"));
        const pinned = "4.1.5";
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Effect pinned by its lockfile",
            files: [
              manifest,
              source,
              {
                path: "package-lock.json",
                content: JSON.stringify({
                  name: "shortcut",
                  lockfileVersion: 3,
                  packages: {
                    "": { dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" } },
                    "node_modules/effect": { version: pinned },
                  },
                }),
              },
            ],
          },
          headers,
        );
        yield* evidence.json("locked-effect.json", {
          status: created.status,
          body: created.body ?? null,
        });
        expect(created.status, JSON.stringify(created.body)).not.toBe(200);
        const refused = yield* body(Refused, created);
        expect(refused.message).toContain(`The app installs effect ${pinned}`);
        expect(refused.message).toContain(`update package-lock.json, which pins effect ${pinned}`);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRegistryReadLost.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) }),
          ),
        )(manifest.content);
        const locked = yield* lockedNpmRegistry;
        const front = yield* registryInFront(locked.url, {
          name: "dropped-once",
          version: "1.0.0",
          dependencies: {},
          tarball: yield* packageTarball({
            "package.json": JSON.stringify({
              name: "dropped-once",
              version: "1.0.0",
              type: "module",
              exports: { ".": "./index.js" },
            }),
            "index.js": 'export const word = "read again";\n',
          }),
          dropFirstMetadata: true,
        });
        yield* serverControl("stop");
        yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: front.url });
        yield* serverControl("start");
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Registry read lost",
            files: [
              {
                path: "package.json",
                content: JSON.stringify({
                  ...JSON.parse(manifest.content),
                  dependencies: { ...base.dependencies, "dropped-once": "1.0.0" },
                }),
              },
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { word } from "dropped-once";
export const access = Access.declare({ public: ["/word"] });
export const app = HttpRouter.add("GET", "/word", Effect.succeed(HttpServerResponse.text(word)));
`,
              },
            ],
          },
          headers,
        );
        yield* evidence.json("deploy.json", {
          status: created.status,
          body: created.body ?? null,
          metadataRequests: front.metadataRequests(),
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const deployed = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers)
            .pipe(Effect.orDie),
        );
        expect(
          front.metadataRequests(),
          "the dropped read, the read sent once more, and the install's own read",
        ).toBe(3);
        const answer = yield* appAddress(target.metadata.origin, deployed.app.id, "/word");
        expect({
          status: answer.status,
          text: answer.chunks.map((chunk) => chunk.text).join(""),
        }).toEqual({ status: 200, text: "read again" });
      }),
    ),
  );
});
