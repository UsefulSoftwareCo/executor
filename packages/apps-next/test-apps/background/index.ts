/**
 * Not one of the example apps: the platform's own check of background work on a host. A job
 * every twenty seconds, a workflow that sleeps across redeploys, and a step that fails, pauses
 * on the durable clock and is tried again. Every event records the deploy that ran it and the
 * copy of the app it ran in (made once when that copy started), so a scenario can tell a run in a
 * loaded app from one that started it cold, and which version finished a run. Each event also
 * carries when its copy's module was evaluated and when its Layer was built, to time a start.
 * `burn` and `burn_on_tick` do a fixed amount of pure computation, counted in rounds rather than
 * time because a Worker's clock does not move while it computes, so a scenario can see where
 * Cloud counts an app's own CPU and what happens past the limit.
 */
import { Cron, DateTime, Duration, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow";
import { version } from "./version.ts";

const loadedAt = Date.now();

class NotYet extends Schema.TaggedError<NotYet>()("NotYet", { message: Schema.String }) {}

const burn = (rounds: number) => {
  let hash = 0x811c9dc5 | 0;
  for (let i = 0; i < rounds; i++) {
    hash ^= i;
    hash = Math.imul(hash, 0x01000193);
    hash ^= hash >>> 13;
  }
  return hash >>> 0;
};

const Event = Schema.Struct({
  kind: Schema.String,
  detail: Schema.String,
  version: Schema.String,
  copy: Schema.String,
  at: Schema.Finite,
  loadedAt: Schema.NullOr(Schema.Finite),
  builtAt: Schema.NullOr(Schema.Finite),
});

const Nap = Workflow.make("Nap", {
  payload: { id: Schema.String, seconds: Schema.Finite },
  idempotencyKey: ({ id }) => id,
});

const SlowStep = Workflow.make("SlowStep", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const TwoSleeps = Workflow.make("TwoSleeps", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const Retry = Workflow.make("Retry", {
  payload: { id: Schema.String, failures: Schema.Finite },
  error: NotYet,
  idempotencyKey: ({ id }) => id,
});

const appFor = (copy: string, builtAt: number) => {
  const record = (kind: string, detail: string) =>
    Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) =>
        sql`INSERT INTO events (kind, detail, version, copy, at, loaded_at, built_at) VALUES (${kind}, ${detail}, ${version}, ${copy}, ${Date.now()}, ${loadedAt}, ${builtAt})`,
    ).pipe(Effect.asVoid, Effect.orDie);

  const NapLive = Nap.toLayer(({ id, seconds }) =>
    Effect.gen(function* () {
      yield* Activity.make({ name: "began", execute: record("nap-began", id) });
      yield* DurableClock.sleep({ name: "nap", duration: Duration.seconds(seconds) });
      yield* Activity.make({ name: "ended", execute: record("nap-ended", id) });
    }),
  );

  const SlowStepLive = SlowStep.toLayer(({ id }) =>
    Effect.gen(function* () {
      yield* Activity.make({
        name: "slow",
        execute: Effect.gen(function* () {
          yield* record("slow-began", id);
          yield* Effect.sleep("3 seconds");
          yield* record("slow-ended", id);
        }),
      });
      yield* Activity.make({ name: "after", execute: record("slow-run-ended", id) });
    }),
  );

  const TwoSleepsLive = TwoSleeps.toLayer(({ id }) =>
    Effect.gen(function* () {
      yield* DurableClock.sleep({ name: "short", duration: Duration.seconds(1) });
      yield* DurableClock.sleep({ name: "long", duration: Duration.seconds(30) });
      yield* Activity.make({ name: "ended", execute: record("two-sleeps-ended", id) });
    }),
  );

  const RetryLive = Retry.toLayer(({ id, failures }) => {
    const attempt = (
      n: number,
    ): Effect.Effect<
      void,
      NotYet,
      SqlClient.SqlClient | WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance
    > =>
      Activity.make({
        name: "step",
        error: NotYet,
        execute: Effect.flatMap(record("step-attempt", `${id}:${n}`), () =>
          n <= failures
            ? Effect.fail(new NotYet({ message: `attempt ${n} fails on purpose` }))
            : Effect.void,
        ),
      }).pipe(
        Effect.provideService(Activity.CurrentAttempt, n),
        Effect.catch((error) =>
          n > failures + 1
            ? Effect.fail(error)
            : DurableClock.sleep({ name: `pause-${n}`, duration: Duration.seconds(10) }).pipe(
                Effect.andThen(attempt(n + 1)),
              ),
        ),
      );
    return Effect.andThen(
      attempt(1),
      Activity.make({ name: "done", execute: record("step-done", id) }),
    );
  });

  const Tick = ClusterCron.make({
    name: "tick",
    cron: Cron.parseUnsafe("*/20 * * * * *", "UTC"),
    calculateNextRunFromPrevious: true,
    execute: Effect.gen(function* () {
      const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
      yield* record("tick", slot);
      const sql = yield* SqlClient.SqlClient;
      const pending = yield* sql<{ id: number; rounds: number }>`SELECT id, rounds FROM burns`.pipe(
        Effect.orDie,
      );
      for (const { id, rounds } of pending) {
        yield* sql`DELETE FROM burns WHERE id = ${id}`.pipe(Effect.orDie);
        yield* record("tick-burn", `${slot}:${rounds}:${burn(rounds)}`);
      }
    }),
  });

  const Tools = Toolkit.make(
    Tool.make("start_nap", {
      parameters: Schema.Struct({ id: Schema.String, seconds: Schema.Finite }),
      success: Schema.String,
      dependencies: [WorkflowEngine.WorkflowEngine],
    }),
    Tool.make("start_slow_step", {
      parameters: Schema.Struct({ id: Schema.String }),
      success: Schema.String,
      dependencies: [WorkflowEngine.WorkflowEngine],
    }),
    Tool.make("start_two_sleeps", {
      parameters: Schema.Struct({ id: Schema.String }),
      success: Schema.String,
      dependencies: [WorkflowEngine.WorkflowEngine],
    }),
    Tool.make("start_retry", {
      parameters: Schema.Struct({ id: Schema.String, failures: Schema.Finite }),
      success: Schema.String,
      dependencies: [WorkflowEngine.WorkflowEngine],
    }),
    Tool.make("burn", {
      description: "Compute for a fixed number of rounds and answer the result",
      parameters: Schema.Struct({ rounds: Schema.Finite }),
      success: Schema.Struct({ rounds: Schema.Finite, result: Schema.Finite, copy: Schema.String }),
      dependencies: [SqlClient.SqlClient],
    }),
    Tool.make("burn_from_start", {
      description: "Compute from the handler's first line, and say when it began",
      parameters: Schema.Struct({ rounds: Schema.Finite }),
      success: Schema.Struct({ startedAt: Schema.Finite, result: Schema.Finite }),
    }),
    Tool.make("burn_on_tick", {
      description: "Make the next tick compute for a fixed number of rounds",
      parameters: Schema.Struct({ rounds: Schema.Finite }),
      success: Schema.String,
      dependencies: [SqlClient.SqlClient],
    }),
    Tool.make("events", {
      description: "Every event the app recorded",
      success: Schema.Array(Event),
      dependencies: [SqlClient.SqlClient],
    }).annotate(Tool.Readonly, true),
  );

  const ToolsLive = Tools.toLayer({
    start_nap: (payload) => Effect.as(Nap.execute(payload, { discard: true }), "started"),
    start_retry: (payload) => Effect.as(Retry.execute(payload, { discard: true }), "started"),
    start_slow_step: (payload) =>
      Effect.as(SlowStep.execute(payload, { discard: true }), "started"),
    start_two_sleeps: (payload) =>
      Effect.as(TwoSleeps.execute(payload, { discard: true }), "started"),
    burn: ({ rounds }) =>
      Effect.sync(() => burn(rounds)).pipe(
        Effect.tap((result) => record("burn", `${rounds}:${result}`)),
        Effect.map((result) => ({ rounds, result, copy })),
      ),
    burn_from_start: ({ rounds }) =>
      Effect.sync(() => {
        const startedAt = Date.now();
        return { startedAt, result: burn(rounds) };
      }),
    burn_on_tick: ({ rounds }) =>
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) => sql`INSERT INTO burns (rounds) VALUES (${rounds})`,
      ).pipe(Effect.orDie, Effect.as("queued")),
    events: () =>
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) =>
          sql<
            typeof Event.Type
          >`SELECT kind, detail, version, copy, at, loaded_at AS "loadedAt", built_at AS "builtAt" FROM events ORDER BY id`,
      ).pipe(Effect.orDie),
  });

  return Layer.mergeAll(
    NapLive,
    TwoSleepsLive,
    SlowStepLive,
    RetryLive,
    Tick,
    McpServer.toolkit(Tools).pipe(
      Layer.provide(ToolsLive),
      Layer.provide(
        McpServer.layerHttpRequestScoped({
          name: "background",
          version: "1.0.0",
          path: "/mcp",
          protocols: [McpProtocol.v2026_07_28],
        }),
      ),
    ),
  );
};

export const app = Layer.unwrap(
  Effect.map(
    Effect.sync(() => [crypto.randomUUID(), Date.now()] as const),
    ([copy, builtAt]) => appFor(copy, builtAt),
  ),
);
