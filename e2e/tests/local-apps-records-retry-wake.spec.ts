import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Runs = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({
      run: Schema.String,
      name: Schema.String,
      status: Schema.String,
      updatedAt: Schema.String,
      wakeAt: Schema.NullOr(Schema.String),
    }),
  ),
});

const pauseSeconds = 20;
const retryApp = `import { Duration, Effect, Layer, Schema } from "effect"
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Flaky = Workflow.make("Flaky", { payload: { id: Schema.String }, success: Schema.String, idempotencyKey: ({ id }) => id })
const attempt = (n: number): Effect.Effect<string, never, WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance> =>
  Activity.make({
    name: "flaky-" + n,
    success: Schema.String,
    error: Schema.String,
    execute: n < 3 ? Effect.fail("not yet") : Effect.succeed("done"),
  }).pipe(
    Effect.catch(() =>
      DurableClock.sleep({ name: "pause-" + n, duration: Duration.seconds(${pauseSeconds} * n) }).pipe(
        Effect.andThen(attempt(n + 1)),
      ),
    ),
  )
const FlakyLive = Flaky.toLayer(() => attempt(1))
const Start = Tool.make("start", { success: Schema.String, dependencies: [WorkflowEngine.WorkflowEngine] }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Start)
const ToolsLive = Tools.toLayer({
  start: () => Effect.as(Flaky.execute({ id: "the-flaky-one" }, { discard: true }), "started").pipe(Effect.orDie),
})
export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(
    Layer.provide(ToolsLive),
    Layer.provide(McpServer.layerHttpRequestScoped({ name: "flaky", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
  ),
  FlakyLive,
)
`;

layer(TestLive, { excludeTestServices: true })("Local records of a retry pause", (it) => {
  it.effect(
    scenarios.localAppsRecordsRetryWake.title,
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
              name: "Retries with a pause",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "retries-with-a-pause",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                { path: "index.ts", content: retryApp },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-records-retry-wake");
          yield* client.use("start", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].start`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
          );
          const seen: Array<{
            readonly at: number;
            readonly status: string;
            readonly wakeAt: string | null;
          }> = [];
          const deadline = Date.now() + (pauseSeconds * 3 + 60) * 1000;
          let done = false;
          while (!done && Date.now() < deadline) {
            const page = yield* Effect.flatMap(
              session.send("GET", `/api/apps/${app.id}/runs?name=Flaky`, undefined, headers),
              (response) => body(Runs, response),
            );
            const run = page.runs[0];
            if (run !== undefined) {
              const last = seen.at(-1);
              if (last === undefined || last.status !== run.status || last.wakeAt !== run.wakeAt)
                seen.push({ at: Date.now(), status: run.status, wakeAt: run.wakeAt });
              done = run.status === "completed";
            }
            yield* Effect.sleep("500 millis");
          }
          yield* evidence.json("retry-wake.json", seen);
          yield* Effect.logInfo(`retry wake: ${JSON.stringify(seen)}`);
          expect(done, "the run completed after two pauses").toBe(true);
          const pauses = seen.filter(
            (entry) => entry.status === "sleeping" && entry.wakeAt !== null,
          );
          expect(pauses.length, "both pauses were seen asleep").toBeGreaterThanOrEqual(2);
          for (const [index, pause] of pauses.slice(0, 2).entries()) {
            const wakesIn = Date.parse(pause.wakeAt!) - pause.at;
            expect(
              wakesIn,
              `pause ${index + 1}: wakeAt is when the run next wakes (${JSON.stringify(seen)})`,
            ).toBeGreaterThan(pauseSeconds * (index + 1) * 1000 - 5_000);
          }
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
