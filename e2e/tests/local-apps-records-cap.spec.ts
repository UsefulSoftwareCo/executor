import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Call = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  trace: Schema.NullOr(Schema.String),
});
const Calls = Schema.Struct({ calls: Schema.Array(Call) });
const Trimmed = Schema.Struct({
  bytes: Schema.Number,
  capBytes: Schema.Number,
  calls: Schema.Number,
  traces: Schema.Number,
  runs: Schema.Number,
  nothingLeftToTrim: Schema.Boolean,
  lastAt: Schema.NullOr(Schema.String),
  oldestCall: Schema.NullOr(Schema.String),
  oldestTrace: Schema.NullOr(Schema.String),
});
const Runs = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({ run: Schema.String, name: Schema.String, status: Schema.String }),
  ),
  health: Schema.Struct({ trimmed: Trimmed }),
});

const capBytes = 2_000_000;

const noisyApp = `import { Cron, Effect, Layer, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { DurableClock, Workflow, WorkflowEngine } from "effect/workflow"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

class Refused extends Schema.TaggedError<Refused>()("Refused", { why: Schema.String }) {}

const Tick = ClusterCron.make({ name: "tick", cron: Cron.parseUnsafe("*/2 * * * * *", "UTC"), execute: Effect.void })

const Long = Workflow.make("Long", { payload: { id: Schema.String }, success: Schema.String, idempotencyKey: ({ id }) => id })
const LongLive = Long.toLayer(({ id }) => Effect.as(DurableClock.sleep({ name: "an-hour", duration: "1 hour" }), id))

const line = "x".repeat(1_500)
const Noisy = Tool.make("noisy", { success: Schema.String }).annotate(Tool.Readonly, true)
const Fails = Tool.make("fails", { success: Schema.String, failure: Refused }).annotate(Tool.Readonly, true)
const Start = Tool.make("start", { success: Schema.String, dependencies: [WorkflowEngine.WorkflowEngine] }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Noisy, Fails, Start)
const ToolsLive = Tools.toLayer({
  noisy: () => Effect.as(Effect.forEach([1, 2, 3], (n) => Effect.log(n + " " + line), { discard: true }), "ok"),
  fails: () => Effect.fail(new Refused({ why: "on purpose" })),
  start: () => Effect.as(Long.execute({ id: "the-long-one" }, { discard: true }), "started").pipe(Effect.orDie)
})

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(
    Layer.provide(ToolsLive),
    Layer.provide(McpServer.layerHttpRequestScoped({ name: "noisy", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
  ),
  LongLive,
  Tick
)
`;

layer(TestLive, { excludeTestServices: true })("Local records size cap", (it) => {
  it.effect(
    scenarios.localAppsRecordsCap.title,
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
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Records cap",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "records-cap",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                { path: "index.ts", content: noisyApp },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const get = <A>(path: string, schema: Schema.Codec<A>) =>
            Effect.flatMap(
              session.send("GET", `/api/apps/${app.id}${path}`, undefined, headers),
              (response) => body(schema, response),
            );
          const client = yield* mcp.connect(target.apiKey, "local-apps-records-cap");
          const call = (name: string) =>
            client.use(name, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input: {} },
                  },
                },
                undefined,
                { signal },
              ),
            );
          yield* call("start");
          yield* call("fails");
          yield* call("noisy");
          const first = yield* get("/records/calls?kind=tool", Calls).pipe(
            Effect.flatMap((page) => {
              const failing = page.calls.find((row) => row.name === "fails" && row.trace !== null);
              const noisy = page.calls.find((row) => row.name === "noisy" && row.trace !== null);
              return failing === undefined || noisy === undefined
                ? Effect.fail("calls not recorded yet")
                : Effect.succeed({ failing: failing.trace!, noisy: noisy.trace! });
            }),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
          );
          const noisyTraces: Array<string> = [first.noisy];
          for (let n = 0; n < 600; n++) {
            yield* call("noisy");
            if (n % 50 === 49) {
              const latest = yield* get("/records/calls?kind=tool", Calls);
              for (const row of [...latest.calls].reverse())
                if (row.name === "noisy" && row.trace !== null && !noisyTraces.includes(row.trace))
                  noisyTraces.push(row.trace);
            }
          }
          const started = Date.now();
          const page = yield* get("/runs", Runs).pipe(
            Effect.flatMap((page) =>
              page.health.trimmed.traces > 0 &&
              page.health.trimmed.bytes <= page.health.trimmed.capBytes
                ? Effect.succeed(page)
                : Effect.fail(page.health.trimmed),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 120 }),
          );
          const health = page.health.trimmed;
          const read = (path: string) =>
            Effect.map(
              session.send("GET", `/api/apps/${app.id}${path}`, undefined, headers),
              (response) => ({ status: response.status, body: response.body }),
            );
          const traceAnswers: Array<{ readonly trace: string; readonly status: number }> = [];
          let trimmedTrace: { readonly status: number; readonly body: unknown } | undefined;
          for (const trace of [...noisyTraces].reverse()) {
            const answer = yield* read(`/records/traces/${trace}`);
            traceAnswers.push({ trace, status: answer.status });
            if (answer.status !== 200 && trimmedTrace === undefined) trimmedTrace = answer;
          }
          const ticks = page.runs.filter((run) => run.name === "tick");
          let slot = Date.parse(ticks[ticks.length - 1]!.run.slice("scheduled:tick:".length));
          let trimmedRun: {
            readonly run: string;
            readonly status: number;
            readonly body: unknown;
          } = { run: "", status: 200, body: null };
          for (let step = 0; step < 60 && trimmedRun.status === 200; step++) {
            slot -= 2_000;
            const run = `scheduled:tick:${new Date(slot).toISOString()}`;
            trimmedRun = { run, ...(yield* read(`/runs/${encodeURIComponent(run)}`)) };
          }
          const failingTrace = yield* session.send(
            "GET",
            `/api/apps/${app.id}/records/traces/${first.failing}`,
            undefined,
            headers,
          );
          yield* evidence.json("cap.json", {
            health,
            secondsToTrim: (Date.now() - started) / 1000,
            trimmedTrace,
            traceAnswers,
            failingTrace: failingTrace.status,
            trimmedRun,
            runs: page.runs,
          });
          expect(health.capBytes).toBe(capBytes);
          expect(health.bytes, "back under the cap").toBeLessThanOrEqual(health.capBytes);
          expect(health.oldestTrace).not.toBeNull();
          expect(
            traceAnswers[traceAnswers.length - 1]?.status,
            "the oldest ordinary success was trimmed",
          ).not.toBe(200);
          expect(
            trimmedTrace?.status,
            "the newest trace the cap removed answers from its tombstone",
          ).toBe(410);
          expect(trimmedTrace?.body).toMatchObject({ _tag: "TraceCleanedUp" });
          expect(JSON.stringify(trimmedTrace?.body), "it says space, not age").toContain(
            "to keep this app's records under",
          );
          expect(failingTrace.status, "an older failure is still held").toBe(200);
          expect(health.runs, "ended runs are trimmed for space too").toBeGreaterThan(0);
          expect(health.nothingLeftToTrim).toBe(false);
          expect(
            trimmedRun.status,
            "the tick just before the oldest one held was trimmed and answers from its tombstone",
          ).toBe(410);
          expect(trimmedRun.body).toMatchObject({ _tag: "RunCleanedUp" });
          expect(JSON.stringify(trimmedRun.body), "it says space, not age").toContain(
            "to keep this app's records under",
          );
          expect(
            page.runs.find((run) => run.name === "Long")?.status,
            "a run still going is never trimmed",
          ).toBe("sleeping");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
