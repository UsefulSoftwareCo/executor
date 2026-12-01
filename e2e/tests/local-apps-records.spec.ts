import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Path, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { Evidence } from "../support/evidence.ts";
import { recordsBreakdown } from "../support/records-breakdown.ts";
import { appsManifest } from "../support/apps-release.ts";

const todaysApp = [
  {
    path: "index.ts",
    content: 'import { defineApp } from "apps"; export default defineApp({}, async () => ({}));',
  },
  appsManifest,
];

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});
const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Call = Schema.Struct({
  approval: Schema.optional(Schema.NullOr(Schema.String)),
  start: Schema.optional(Schema.NullOr(Schema.String)),
  startMs: Schema.optional(Schema.NullOr(Schema.Number)),
  error: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
    ),
  ),
  id: Schema.String,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  via: Schema.NullOr(Schema.String),
  caller: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  durationMs: Schema.Number,
});
const Calls = Schema.Struct({ calls: Schema.Array(Call), next: Schema.NullOr(Schema.String) });
const NotMeasured = Schema.Struct({
  health: Schema.Struct({
    usage: Schema.Struct({
      measured: Schema.Literal(false),
      cpuMs: Schema.Null,
      wallMs: Schema.Null,
      note: Schema.String,
    }),
  }),
  calls: Schema.Array(
    Schema.Struct({
      usage: Schema.Struct({ cpuMs: Schema.Null, wallMs: Schema.Null, note: Schema.String }),
    }),
  ),
});
const Trace = Schema.Struct({
  trace: Schema.String,
  call: Schema.NullOr(Call),
  spans: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      parent: Schema.NullOr(Schema.String),
    }),
  ),
  focused: Schema.Boolean,
});
const Step = Schema.Struct({
  step: Schema.String,
  generation: Schema.Number,
  attempts: Schema.Number,
  replays: Schema.Number,
  status: Schema.String,
});
const Run = Schema.Struct({
  run: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  payload: Schema.Unknown,
  wakeAt: Schema.NullOr(Schema.String),
});
const Runs = Schema.Struct({ runs: Schema.Array(Run), next: Schema.NullOr(Schema.String) });
const Health = Schema.Struct({
  health: Schema.Struct({
    startFailure: Schema.NullOr(
      Schema.Struct({ reason: Schema.String, settings: Schema.Array(Schema.String) }),
    ),
    parkedRuns: Schema.Number,
    failedRecordWrites: Schema.Number,
  }),
});
const RunDetail = Schema.Struct({
  ...Run.fields,
  steps: Schema.Array(Step),
  actions: Schema.Array(Schema.String),
});
const Control = Schema.Struct({ run: Schema.String, status: Schema.String, note: Schema.String });
const Answer = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
  truncated: Schema.Boolean,
});
const Rejected = Schema.Struct({ _tag: Schema.Literal("QueryRejected"), reason: Schema.String });

const exampleFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve("packages/apps-next/example");
  const files: Array<{ path: string; content: string }> = [];
  const walk = (directory: string): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      for (const name of yield* fs.readDirectory(path.join(root, directory))) {
        if (name === "node_modules") continue;
        const relative = directory === "" ? name : `${directory}/${name}`;
        if ((yield* fs.stat(path.join(root, relative))).type === "Directory") yield* walk(relative);
        else
          files.push({
            path: relative,
            content: yield* fs.readFileString(path.join(root, relative)),
          });
      }
    });
  yield* walk("");
  return files;
});

const faultsIndex = `import { Access } from "apps"
import { Effect, Layer, Schema, Stream } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServerResponse } from "effect/http"

export const access = Access.declare({ public: ["/slow", "/broken"] })

class Refused extends Schema.TaggedError<Refused>()("Refused", { why: Schema.String }) {}
class OverQuota extends Schema.TaggedError<OverQuota>()("OverQuota", { message: Schema.String }) {}

const Fails = Tool.make("fails", { description: "Always refuses", success: Schema.String, failure: Refused })
const Dies = Tool.make("dies", { description: "Always dies", success: Schema.String })
const Declines = Tool.make("declines", { description: "Always declines with the author's message", success: Schema.String, failure: OverQuota })
const Faults = Toolkit.make(Fails, Dies, Declines)
const FaultsLive = Faults.toLayer({
  fails: () => Effect.fail(new Refused({ why: "on purpose" })),
  dies: () => Effect.die(new Error("died on purpose")),
  declines: () => Effect.fail(new OverQuota({ message: "You have used this month's 100 summaries; more open on the 1st." }))
})

const Mcp = McpServer.toolkit(Faults).pipe(
  Layer.provide(FaultsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "faults", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)

const encoder = new TextEncoder()
const Routes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/slow",
    Effect.succeed(HttpServerResponse.stream(
      Stream.fromIterable(Array.from({ length: 30 }, (_, i) => i)).pipe(
        Stream.mapEffect((i) => Effect.as(Effect.sleep(i === 0 ? 0 : 500), encoder.encode("tick " + i + "\\n")))
      ),
      { contentType: "text/plain" }
    ))
  ),
  HttpRouter.add(
    "GET",
    "/broken",
    Effect.succeed(HttpServerResponse.stream(
      Stream.concat(Stream.make(encoder.encode("first\\n")), Stream.fail(new Error("broke mid-reply"))),
      { contentType: "text/plain" }
    ))
  )
)

export const app = Layer.mergeAll(Mcp, Routes)
`;

const appAddress = (
  origin: string,
  app: string,
  path: string,
  abortAfterMs?: number,
  extra: Record<string, string> = {},
) =>
  Effect.callback<{
    readonly status: number;
    readonly text: string;
    readonly error: string | null;
  }>((resume) => {
    const server = new URL(origin);
    let text = "";
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: { ...extra, host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
        });
        response.on("end", () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, text, error: null })),
        );
        response.on("error", (error) =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, text, error: String(error) })),
        );
        response.on("aborted", () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, text, error: "aborted" })),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.succeed({ status: 0, text, error: String(error) })));
    if (abortAfterMs !== undefined) setTimeout(() => sent.destroy(), abortAfterMs);
    sent.end();
  });

const until = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 120 }));

layer(TestLive, { excludeTestServices: true })("Local app records", (it) => {
  it.effect(scenarios.localAppsRecords.title, (context) =>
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
          { owner: "local", name: "Recorded", files: yield* exampleFiles },
          headers,
        );
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );

        const read = <A>(
          label: string,
          schema: Schema.Codec<A>,
          method: "GET" | "POST",
          path: string,
          payload?: unknown,
        ) =>
          Effect.gen(function* () {
            const response = yield* session.send(
              method,
              `/api/apps/${app.id}${path}`,
              payload,
              headers,
            );
            const value = yield* body(schema, response);
            yield* evidence.json(`${label}.json`, value);
            return value;
          });

        const client = yield* mcp.connect(target.apiKey, "local-apps-records");
        const Pending = Schema.Struct({
          status: Schema.Literal("approval-required"),
          requestId: Schema.String,
        });
        const tool = <A>(name: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.flatMap(
            client.use(name, (client, signal) =>
              client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                signal,
              }),
            ),
            (result) => {
              const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
              if (pending._tag === "None")
                return Schema.decodeUnknownEffect(schema)(result.structuredContent);
              const requestId = pending.value.requestId;
              return Effect.flatMap(
                client.use(`${name}: approve`, (client, signal) =>
                  client.callTool(
                    {
                      name: "resume",
                      arguments: { requestId, response: { action: "accept", content: {} } },
                    },
                    undefined,
                    { signal },
                  ),
                ),
                (approved) => Schema.decodeUnknownEffect(schema)(approved.structuredContent),
              );
            },
          );
        const call = (name: string, input: unknown) =>
          tool("call", { calls: { path: `tools.${app.slug}.${name}`, input } }, Called);

        const operations = [
          "appRuns.list",
          "appRuns.get",
          "appRuns.cancel",
          "appRuns.rerun",
          "appRuns.runJob",
          "appRecords.calls",
          "appRecords.trace",
          "appRecords.query",
          "appRecords.database",
        ].map((operation) => `tools.executor.${operation}`);
        const described = yield* tool("describe", { paths: operations }, Described);
        yield* evidence.json(
          "described.json",
          described.items.map((item) => item.path),
        );
        expect(described.items.map((item) => item.path).sort()).toEqual([...operations].sort());

        yield* call("add_note", { text: "from the gateway" });
        const calls = yield* until(
          Effect.flatMap(read("calls", Calls, "GET", "/records/calls?kind=tool"), (page) =>
            page.calls.length > 0 ? Effect.succeed(page) : Effect.fail("no call yet"),
          ),
        );
        const added = calls.calls.find((row) => row.name === "add_note");
        expect(added).toMatchObject({ kind: "tool", via: "call", caller: "local", outcome: "ok" });
        const usage = yield* read("usage", NotMeasured, "GET", "/records/calls?kind=tool");
        expect(
          [usage.health.usage.note, ...usage.calls.map((row) => row.usage.note)],
          "local does not measure an app's CPU: every figure is null and says so, never zero",
        ).toEqual(
          Array(usage.calls.length + 1).fill(
            "Not measured on this host: only Executor Cloud reports an app's CPU and wall time.",
          ),
        );

        yield* tool(
          "execute",
          { code: `return await tools[${JSON.stringify(app.slug)}].list_notes({})` },
          Schema.Struct({ execution: Schema.Struct({ ok: Schema.Literal(true) }) }),
        );
        const executed = yield* until(
          Effect.flatMap(
            read("executed", Calls, "GET", "/records/calls?name=list_notes"),
            (page) =>
              page.calls.length > 0
                ? Effect.succeed(page.calls[0])
                : Effect.fail("no list_notes row"),
          ),
        );
        expect(executed).toMatchObject({ kind: "tool", via: "execute", outcome: "ok" });
        const browser = yield* api.session();
        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* browser.send("POST", "/auth/pair", undefined, headers),
        );
        expect(
          (yield* api.request(browser, "POST", "/auth/exchange", {
            token: new URL(pairing.url).hash.slice("#pair=".length),
          })).status,
        ).toBe(200);
        const clicked = yield* api.request(
          browser,
          "POST",
          `/dashboard/api/apps/${app.id}/tools/run`,
          { tool: "list_notes", input: {} },
        );
        yield* evidence.json("dashboard-run.json", { status: clicked.status, body: clicked.body });
        const fromDashboard = yield* until(
          Effect.flatMap(
            read("dashboard-run-rows", Calls, "GET", "/records/calls?name=list_notes"),
            (page) => {
              const row = page.calls.find((call) => call.via !== "execute");
              return row === undefined ? Effect.fail("no dashboard row") : Effect.succeed(row);
            },
          ),
        );
        expect(fromDashboard.via, "a person's click is told apart from an agent's call").toBe(
          "dashboard",
        );
        expect(added?.trace).toMatch(/^[0-9a-f]{32}$/u);
        expect(added?.version).toMatch(/^bld_/u);

        const attempt = yield* read(
          "approved-attempt",
          Calls,
          "GET",
          `/records/calls?approval=${encodeURIComponent(added?.approval ?? "none")}`,
        );
        expect(added?.approval).toMatch(/^apr_/u);
        expect(attempt.calls.map((row) => [row.name, row.outcome]).sort()).toEqual([
          ["add_note", "approved"],
          ["add_note", "ok"],
        ]);

        const paused = yield* client.use("add_note, to be declined", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: {
                calls: { path: `tools.${app.slug}.add_note`, input: { text: "declined" } },
              },
            },
            undefined,
            { signal },
          ),
        );
        const declined = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ status: Schema.Literal("approval-required"), requestId: Schema.String }),
        )(paused.structuredContent);
        yield* client.use("decline add_note", (client, signal) =>
          client.callTool(
            {
              name: "resume",
              arguments: { requestId: declined.requestId, response: { action: "decline" } },
            },
            undefined,
            { signal },
          ),
        );
        const denied = yield* until(
          Effect.flatMap(
            read(
              "denied-attempt",
              Calls,
              "GET",
              `/records/calls?approval=${encodeURIComponent(declined.requestId)}`,
            ),
            (page) =>
              page.calls.some((row) => row.outcome === "denied")
                ? Effect.succeed(page)
                : Effect.fail("no denied row"),
          ),
        );
        expect(
          denied.calls.map((row) => [row.name, row.outcome, row.caller]),
          "a declined attempt is one row: the question, ended as denied",
        ).toEqual([["add_note", "denied", "local"]]);

        const trace = yield* until(
          Effect.flatMap(read("trace", Trace, "GET", `/records/traces/${added?.trace}`), (found) =>
            found.spans.some((span) => span.name === "tools/call add_note")
              ? Effect.succeed(found)
              : Effect.fail("no spans yet"),
          ),
        );
        expect(trace.call?.id).toBe(added?.id);

        const started = yield* call("start_reminder", { id: "soon", seconds: 2 });
        expect(started.execution.value.ok).toBe(true);
        const reminder = yield* until(
          Effect.flatMap(read("runs", Runs, "GET", "/runs?kind=workflow&name=Reminder"), (page) => {
            const done = page.runs.find(
              (run) =>
                (run.payload as { id?: string } | null)?.id === "soon" &&
                run.status === "completed",
            );
            return done === undefined ? Effect.fail("not completed") : Effect.succeed(done);
          }),
        );
        const detail = yield* read(
          "run",
          RunDetail,
          "GET",
          `/runs/${encodeURIComponent(reminder.run)}`,
        );
        expect(detail.steps.map((step) => [step.step, step.attempts, step.status])).toEqual([
          ["started", 1, "ok"],
          ["finished", 1, "ok"],
        ]);
        expect(detail.steps[0]?.replays).toBe(1);
        expect(detail.actions).toEqual(["rerun"]);

        yield* call("start_reminder", { id: "later", seconds: 3600 });
        const sleeping = yield* until(
          Effect.flatMap(read("sleeping", Runs, "GET", "/runs?status=sleeping"), (page) => {
            const found = page.runs.find(
              (run) => (run.payload as { id?: string } | null)?.id === "later",
            );
            return found === undefined ? Effect.fail("not asleep") : Effect.succeed(found);
          }),
        );
        expect(sleeping.wakeAt).not.toBeNull();
        const cancelled = yield* read(
          "cancel",
          Control,
          "POST",
          `/runs/${encodeURIComponent(sleeping.run)}/cancel`,
        );
        expect(cancelled.status).toBe("cancelling");
        yield* until(
          Effect.flatMap(
            read("cancelled", RunDetail, "GET", `/runs/${encodeURIComponent(sleeping.run)}`),
            (run) => (run.status === "cancelled" ? Effect.void : Effect.fail(run.status)),
          ),
        );

        const rerun = yield* read(
          "rerun",
          Control,
          "POST",
          `/runs/${encodeURIComponent(reminder.run)}/rerun`,
        );
        expect(rerun.status).toBe("running");
        const again = yield* until(
          Effect.flatMap(
            read("rerun-done", RunDetail, "GET", `/runs/${encodeURIComponent(reminder.run)}`),
            (run) =>
              run.status === "completed" && run.generation === 2
                ? Effect.succeed(run)
                : Effect.fail(run.status),
          ),
        );
        expect(
          again.steps.filter((step) => step.generation === 2).map((step) => step.step),
        ).toEqual(["started", "finished"]);

        const notes = yield* read("database", Answer, "POST", "/database/query", {
          sql: "SELECT count(*) AS n FROM notes",
        });
        expect(notes.rows).toEqual([[1]]);
        const refused = yield* session.send(
          "POST",
          `/api/apps/${app.id}/database/query`,
          { sql: "DELETE FROM notes RETURNING id" },
          headers,
        );
        expect(refused.status).toBe(400);
        expect((yield* body(Rejected, refused)).reason).toBe("QueryRefused");
        expect(
          (yield* read("database-after", Answer, "POST", "/database/query", {
            sql: "SELECT count(*) AS n FROM notes",
          })).rows,
        ).toEqual([[1]]);

        const kinds = yield* read("records-query", Answer, "POST", "/records/query", {
          sql: "SELECT kind, count(*) AS n FROM records_invocations GROUP BY kind ORDER BY kind",
        });
        const byKind = Object.fromEntries(kinds.rows.map(([kind, n]) => [String(kind), Number(n)]));
        expect(byKind.migrate).toBe(1);
        expect(byKind.tool).toBeGreaterThanOrEqual(3);
        expect(byKind.internal).toBeGreaterThanOrEqual(1);

        const ticks = yield* until(
          Effect.flatMap(
            read("scheduled", Runs, "GET", "/runs?kind=scheduled&name=tick"),
            (page) =>
              page.runs.some((run) => run.status === "completed")
                ? Effect.succeed(page)
                : Effect.fail("no tick yet"),
          ),
        );
        expect(ticks.runs[0]?.run).toMatch(/^scheduled:tick:/u);

        const now = yield* read("run-job", Control, "POST", "/jobs/tick/run");
        expect(now.run).toMatch(/^scheduled:tick:/u);
        yield* until(
          Effect.flatMap(
            read("run-job-done", RunDetail, "GET", `/runs/${encodeURIComponent(now.run)}`),
            (run) => (run.status === "completed" ? Effect.void : Effect.fail(run.status)),
          ),
        );

        const example = yield* exampleFiles;
        const otherDeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Recorded beside",
            files: [
              ...example.filter((file) => file.path === "package.json"),
              { path: "index.ts", content: faultsIndex },
            ],
          },
          headers,
        );
        expect(otherDeployed.status, JSON.stringify(otherDeployed.body)).toBe(200);
        const beside = (yield* body(Deployed, otherDeployed)).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${beside.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const hex = () => randomBytes(16).toString("hex");
        const idPaths = (ids: { readonly run: string; readonly trace: string }) =>
          [
            ["GET", `/runs/${encodeURIComponent(ids.run)}`],
            ["POST", `/runs/${encodeURIComponent(ids.run)}/cancel`],
            ["POST", `/runs/${encodeURIComponent(ids.run)}/rerun`],
            ["GET", `/records/traces/${ids.trace}`],
            ["GET", `/records/traces/${ids.trace}?span=started`],
          ] as const;
        const elsewhere = { run: reminder.run, trace: added?.trace ?? "" };
        const nowhere = { run: `workflow:Reminder:${hex()}`, trace: hex() };
        const compared: Array<unknown> = [];
        for (const [index, [method, path]] of idPaths(elsewhere).entries()) {
          const madePath = idPaths(nowhere)[index]![1];
          const answer = (target: string, ids: typeof elsewhere) =>
            Effect.map(
              session.send(method, `/api/apps/${beside.id}${target}`, undefined, headers),
              (response) => ({
                status: response.status,
                body: (JSON.stringify(response.body) ?? "")
                  .replaceAll(ids.run, "<run>")
                  .replaceAll(encodeURIComponent(ids.run), "<run>")
                  .replaceAll(ids.trace, "<trace>"),
              }),
            );
          const fromElsewhere = yield* answer(path, elsewhere);
          const fromNowhere = yield* answer(madePath, nowhere);
          compared.push({
            route: `${method} ${path.split("/").slice(0, 2).join("/")}…`,
            fromElsewhere,
            fromNowhere,
          });
          expect(
            fromElsewhere,
            `${method} ${path}: another app's id is answered as an id that exists nowhere`,
          ).toEqual(fromNowhere);
        }
        yield* evidence.json("another-apps-ids.json", compared);
        yield* evidence.json(
          "records-breakdown.json",
          yield* recordsBreakdown((sql) =>
            Effect.map(
              session.send("POST", `/api/apps/${app.id}/records/query`, { sql }, headers),
              (response) => response.body,
            ),
          ),
        );

        const oldSlot = "scheduled:tick:2020-01-06T09:00:00.000Z";
        const oldRun = yield* session.send(
          "GET",
          `/api/apps/${app.id}/runs/${encodeURIComponent(oldSlot)}`,
          undefined,
          headers,
        );
        yield* evidence.json("cleaned-up-slot.json", { status: oldRun.status, body: oldRun.body });
        expect(oldRun.status, "a slot of the app's own job older than records keep").toBe(410);
        expect(oldRun.body).toMatchObject({ _tag: "RunCleanedUp" });
        expect(JSON.stringify(oldRun.body)).toContain("Runs of the job tick that ended before");
        expect(JSON.stringify(oldRun.body), "it does not claim that run existed").not.toContain(
          "was cleaned up on",
        );
        const otherJob = yield* session.send(
          "GET",
          `/api/apps/${app.id}/runs/${encodeURIComponent("scheduled:nightly:2020-01-06T09:00:00.000Z")}`,
          undefined,
          headers,
        );
        expect(otherJob.status, "a job the app does not have is answered as nowhere").toBe(404);
        for (const [label, id] of [
          ["another app's job slot", oldSlot],
          ["a made-up job slot", "scheduled:tick:2019-03-04T05:06:07.000Z"],
        ] as const) {
          const answer = yield* session.send(
            "GET",
            `/api/apps/${beside.id}/runs/${encodeURIComponent(id)}`,
            undefined,
            headers,
          );
          expect(answer.status, `${label}, asked of an app without that job`).toBe(404);
        }

        const todays = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Today's format", files: todaysApp },
          headers,
        );
        expect(todays.status, JSON.stringify(todays.body)).toBe(200);
        const today = (yield* body(Deployed, todays)).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${today.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const notKept: Array<{
          readonly path: string;
          readonly status: number;
          readonly body: unknown;
        }> = [];
        for (const [method, path] of [
          ["GET", "/runs"],
          ["GET", "/records/calls"],
          ["GET", `/records/traces/${randomBytes(16).toString("hex")}`],
          ["POST", "/jobs/tick/run"],
        ] as const) {
          const answer = yield* session.send(
            method,
            `/api/apps/${today.id}${path}`,
            undefined,
            headers,
          );
          notKept.push({ path: `${method} ${path}`, status: answer.status, body: answer.body });
        }
        yield* evidence.json("todays-format-records.json", notKept);
        for (const answer of notKept) {
          expect(answer.status, `${answer.path}: does not apply, not "try later"`).toBe(409);
          expect(answer.body).toMatchObject({
            _tag: "RecordsNotKept",
            message: expect.stringContaining("Asking again will not change this."),
          });
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsRecordsOutcomes.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example app has no package.json"));
        const files = [manifest, { path: "index.ts", content: faultsIndex }];
        const deploy = (payload: Record<string, unknown>) =>
          Effect.gen(function* () {
            const response = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", files, ...payload },
              headers,
            );
            expect(response.status).toBe(200);
            return yield* body(Deployed, response);
          });
        const { app } = yield* deploy({ name: "Faults" });
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const calls = (query: string) =>
          Effect.flatMap(
            session.send("GET", `/api/apps/${app.id}/records/calls?${query}`, undefined, headers),
            (response) => body(Calls, response),
          );
        const recorded = (name: string, outcome: string) =>
          until(
            Effect.flatMap(calls(`name=${encodeURIComponent(name)}`), (page) => {
              const found = page.calls.find((row) => row.outcome === outcome);
              return found === undefined
                ? Effect.fail(
                    `no ${outcome} row for ${name}: ${JSON.stringify(page.calls.map((row) => row.outcome))}`,
                  )
                : Effect.succeed(found);
            }),
          );

        const client = yield* mcp.connect(target.apiKey, "local-apps-records-outcomes");
        const callTool = (name: string) =>
          Effect.flatMap(
            client.use(name, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: { calls: { path: `tools.${app.slug}.${name}`, input: {} } },
                },
                undefined,
                { signal },
              ),
            ),
            (result) => {
              const pending = Schema.decodeUnknownOption(
                Schema.Struct({
                  status: Schema.Literal("approval-required"),
                  requestId: Schema.String,
                }),
              )(result.structuredContent);
              return pending._tag === "None"
                ? Effect.succeed(result)
                : client.use(`${name}: approve`, (client, signal) =>
                    client.callTool(
                      {
                        name: "resume",
                        arguments: {
                          requestId: pending.value.requestId,
                          response: { action: "accept", content: {} },
                        },
                      },
                      undefined,
                      { signal },
                    ),
                  );
            },
          );
        const AgentSaw = Schema.Struct({
          execution: Schema.Struct({
            value: Schema.Struct({
              ok: Schema.Literal(false),
              error: Schema.Struct({
                message: Schema.String,
                response: Schema.Struct({
                  code: Schema.String,
                  status: Schema.Number,
                  message: Schema.String,
                  retryable: Schema.Boolean,
                  recovery: Schema.optionalKey(Schema.Never),
                }),
              }),
            }),
          }),
        });
        const agentSaw = (name: string) =>
          Effect.gen(function* () {
            const content = (yield* callTool(name)).structuredContent;
            yield* evidence.json(`${name}.json`, content);
            return (yield* Schema.decodeUnknownEffect(AgentSaw)(content)).execution.value.error;
          });
        const refusedSeen = yield* agentSaw("fails");
        const declinedSeen = yield* agentSaw("declines");
        for (const [seen, code, says] of [
          [refusedSeen, "Refused", "on purpose"],
          [declinedSeen, "ToolFailed", "You have used this month's 100 summaries"],
        ] as const) {
          expect(seen.response, `${code}: the failure the author declared`).toMatchObject({
            code,
            status: 422,
          });
          expect(
            seen.response.retryable,
            `${code}: Executor adds no guidance of its own; the flag the answer's schema requires is always false`,
          ).toBe(false);
          expect(seen.response).not.toHaveProperty("recovery");
          expect(seen.response.message).toContain(says);
          expect(seen.message, `${code}: not told as a crash`).not.toMatch(
            /HTTP 502|The app threw/u,
          );
        }
        const diedSeen = yield* agentSaw("dies");
        expect(
          diedSeen.message,
          "a tool that is not read-only and dies says only that it may have changed data",
        ).toContain("This call may have changed data.");
        expect(diedSeen.response.retryable).toBe(false);
        const refused = yield* recorded("fails", "tool_error");
        expect(refused).toMatchObject({ kind: "tool", via: "call" });
        expect(["warm", "cold"]).toContain(refused?.start);
        expect(
          refused?.start === "cold" ? typeof refused.startMs : refused?.startMs,
          "startMs is the load's time on a cold start only",
        ).toBe(refused?.start === "cold" ? "number" : null);
        const deployWake = (yield* calls("kind=wake")).calls.find((row) => row.via === "deploy");
        expect(deployWake, "the deploy's wake loaded the app").toMatchObject({ start: "cold" });
        expect(deployWake?.startMs).toEqual(expect.any(Number));
        const cold = yield* calls("start=cold");
        expect(cold.calls.length).toBeGreaterThan(0);
        expect(cold.calls.every((row) => row.start === "cold")).toBe(true);
        const died = yield* until(
          Effect.flatMap(calls("name=dies"), (page) =>
            page.calls.length > 0 ? Effect.succeed(page.calls[0]) : Effect.fail("no dies row"),
          ),
        );
        yield* evidence.json("dies-row.json", died);
        expect(died?.outcome).toBe("tool_error");
        expect(refused?.error).toEqual({
          tag: "Refused",
          message: JSON.stringify({ _tag: "Refused", why: "on purpose" }),
        });
        expect(died?.error).toEqual({
          tag: "Error",
          message: "Tool execution failed due to an internal server error.",
        });
        const Traced = Schema.Struct({
          spans: Schema.Array(
            Schema.Struct({
              name: Schema.String,
              status: Schema.String,
              attributes: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
            }),
          ),
          logs: Schema.Array(Schema.Struct({ level: Schema.String, message: Schema.Unknown })),
        });
        const traceOf = (row: typeof died) =>
          Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/traces/${row?.trace}`,
              undefined,
              headers,
            ),
            (response) => body(Traced, response),
          ).pipe(Effect.tap((trace) => evidence.json(`${row?.name}-trace.json`, trace)));
        const refusedTrace = yield* traceOf(refused);
        expect(
          refusedTrace.spans.find((span) => span.name === "tools/call fails")?.attributes,
        ).toMatchObject({ "error.type": "tool_error" });
        const diedTrace = yield* traceOf(died);
        expect(
          diedTrace.logs.some(
            (log) =>
              log.level === "Error" && JSON.stringify(log.message).includes("died on purpose"),
          ),
          "a defect's real error is a log line in its trace",
        ).toBe(true);
        for (const ran of [refused, died]) {
          expect(ran?.approval).toMatch(/^apr_/u);
          const attempt = yield* calls(`approval=${encodeURIComponent(ran?.approval ?? "none")}`);
          expect(attempt.calls.map((row) => [row.name, row.outcome, row.via]).sort()).toEqual([
            [ran?.name, "approved", "call"],
            [ran?.name, "tool_error", "call"],
          ]);
        }

        const broken = yield* appAddress(target.metadata.origin, app.id, "/broken", undefined, {
          "mcp-method": "tools/call",
          "mcp-name": "forged",
        });
        yield* evidence.json("broken.json", broken);
        const crashed = yield* recorded("GET /broken", "crashed");
        expect(crashed).toMatchObject({ kind: "request", via: "public", caller: null });
        expect((yield* calls("name=forged")).calls).toEqual([]);

        const slow = yield* Effect.forkChild(appAddress(target.metadata.origin, app.id, "/slow"));
        yield* Effect.sleep("1500 millis");
        yield* deploy({ app: app.id });
        const reply = yield* Fiber.join(slow);
        yield* evidence.json("slow.json", {
          status: reply.status,
          bytes: reply.text.length,
          error: reply.error,
        });
        const cut = yield* recorded("GET /slow", "cut_off");
        expect(cut.durationMs).toBeGreaterThan(1_000);
        expect(cut.durationMs).toBeLessThan(14_000);

        const fs = yield* FileSystem.FileSystem;
        const waiting = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Waits for setup",
            files: [
              manifest,
              {
                path: "index.ts",
                content: yield* fs.readFileString(
                  "packages/apps-next/testing/needs-setup/index.ts",
                ),
              },
            ],
          },
          headers,
        );
        expect(waiting.status).toBe(200);
        const setup = (yield* body(Deployed, waiting)).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${setup.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const start = yield* until(
          Effect.flatMap(
            Effect.flatMap(
              session.send(
                "GET",
                `/api/apps/${setup.id}/records/calls?kind=internal&name=start`,
                undefined,
                headers,
              ),
              (response) => body(Calls, response),
            ),
            (page) =>
              page.calls.length > 0 ? Effect.succeed(page.calls[0]) : Effect.fail("no start row"),
          ),
        );
        yield* evidence.json("start-row.json", start);
        expect(start).toMatchObject({ kind: "internal", name: "start", outcome: "error" });
        expect(start?.error?.tag).toBe("missing-setting");
        expect(start?.error?.message).toContain("STRIPE_SECRET");
        const health = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${setup.id}/runs`, undefined, headers),
          (response) => body(Health, response),
        );
        yield* evidence.json("health.json", health);
        expect(health.health).toMatchObject({
          startFailure: { reason: "missing-setting", settings: ["STRIPE_SECRET"] },
          failedRecordWrites: 0,
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
