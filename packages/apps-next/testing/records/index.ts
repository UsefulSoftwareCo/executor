import { Cron, DateTime, Duration, Effect, Layer, Option, Scheduler, Schema } from "effect";
import { ClusterCron, ShardingConfig, SqlMessageStorage } from "effect/cluster";
import * as Digest from "effect/crypto/Digest";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow";
import type { RunRef } from "apps/contract";
import { CLOCK_ENTITY, makeRecorder } from "apps/internal/records";

const recorder = makeRecorder();

const flag = (name: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    Effect.map(
      sql<{ readonly value: string }>`SELECT value FROM probe_flags WHERE name = ${name}`,
      (rows) => rows[0]?.value === "on",
    ),
  );

const called = (key: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql`INSERT INTO probe_calls (key, at) VALUES (${key}, ${Date.now()})`,
  );

class StepError extends Schema.TaggedError<StepError>()("StepError", {
  message: Schema.String,
  step: Schema.String,
}) {}

const gather = (key: string) =>
  Activity.make({
    name: "gather",
    error: StepError,
    execute: Effect.gen(function* () {
      yield* Effect.orDie(called(key));
      if (yield* Effect.orDie(flag("fixed"))) return "ok";
      return yield* new StepError({
        message: 'Expected string at ["items"][1]["body"]',
        step: "gather",
      });
    }),
  });

const payload = { id: Schema.String };
export const Retrying = Workflow.make("Retrying", {
  payload,
  error: StepError,
  idempotencyKey: (p) => p.id,
});
export const RetryingSuspends = Workflow.make("RetryingSuspends", {
  payload,
  error: StepError,
  idempotencyKey: (p) => p.id,
}).annotate(Workflow.SuspendOnFailure, true);
export const Suspends = Workflow.make("Suspends", {
  payload,
  error: StepError,
  idempotencyKey: (p) => p.id,
}).annotate(Workflow.SuspendOnFailure, true);
export const Plain = Workflow.make("Plain", {
  payload,
  error: StepError,
  idempotencyKey: (p) => p.id,
});
export const Sleeper = Workflow.make("Sleeper", { payload, idempotencyKey: (p) => p.id });
export const Napper = Workflow.make("Napper", { payload, idempotencyKey: (p) => p.id });

const workflows = { Retrying, RetryingSuspends, Suspends, Plain, Sleeper, Napper } as const;

const Workflows = Layer.mergeAll(
  Retrying.toLayer(({ id }) =>
    gather(`Retrying:${id}`).pipe(Activity.retry({ times: 2 }), Effect.asVoid),
  ),
  RetryingSuspends.toLayer(({ id }) =>
    gather(`RetryingSuspends:${id}`).pipe(Activity.retry({ times: 2 }), Effect.asVoid),
  ),
  Suspends.toLayer(({ id }) => Effect.asVoid(gather(`Suspends:${id}`))),
  Plain.toLayer(({ id }) => Effect.asVoid(gather(`Plain:${id}`))),
  Sleeper.toLayer(({ id }) =>
    Effect.gen(function* () {
      yield* Effect.orDie(called(`Sleeper:${id}:before`));
      yield* DurableClock.sleep({ name: "nap", duration: Duration.hours(1) });
      yield* Effect.orDie(called(`Sleeper:${id}:after`));
    }),
  ),
  Napper.toLayer(({ id }) =>
    Effect.gen(function* () {
      yield* Activity.make({ name: "first", execute: Effect.orDie(called(`Napper:${id}:first`)) });
      yield* DurableClock.sleep({ name: "nap", duration: Duration.seconds(2) });
      yield* Activity.make({
        name: "second",
        execute: Effect.orDie(called(`Napper:${id}:second`)),
      });
    }),
  ),
);

const job = (name: string, cron: string, fromPrevious: boolean) =>
  ClusterCron.make({
    name,
    cron: Cron.parseUnsafe(cron, "UTC"),
    calculateNextRunFromPrevious: fromPrevious,
    execute: Effect.gen(function* () {
      if (!(yield* flag(`${name}:on`))) return;
      const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
      if (name === "slow") {
        yield* called(`slow-started:${slot}`);
        yield* Effect.sleep("8 seconds");
      }
      yield* called(`${name}:${slot}`);
      if (yield* flag(`${name}:fail`))
        return yield* Effect.die(new Error(`${name} failed on purpose`));
    }).pipe(Effect.orDie),
  });

const Jobs = Layer.mergeAll(
  job("keepalive", "* * * * * *", true),
  job("serial", "*/2 * * * * *", true),
  job("slots", "*/2 * * * * *", false),
  job("slow", "*/2 * * * * *", true),
);

const Storage = SqlMessageStorage.layer.pipe(
  Layer.provide(ShardingConfig.layer({ shardsPerGroup: 1 })),
  Layer.provide(Digest.layerWebCrypto),
);

const json = (value: unknown) => HttpServerResponse.jsonUnsafe(value);
const body = Effect.flatMap(
  HttpServerRequest.HttpServerRequest,
  (request) => request.json,
) as Effect.Effect<Record<string, unknown>, unknown, HttpServerRequest.HttpServerRequest>;
const workflowNamed = (name: unknown) => workflows[String(name) as keyof typeof workflows];

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/__records/flag",
    Effect.gen(function* () {
      const { name, value } = yield* body;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT OR REPLACE INTO probe_flags (name, value) VALUES (${String(name)}, ${String(value)})`;
      return json({ ok: true });
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "POST",
    "/__records/start",
    Effect.gen(function* () {
      const { workflow, id } = yield* body;
      const definition = workflowNamed(workflow);
      const executionId = yield* definition.execute(
        { id: String(id) },
        { discard: true },
      ) as Effect.Effect<string, never, WorkflowEngine.WorkflowEngine>;
      return json({ executionId });
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "POST",
    "/__records/poll",
    Effect.gen(function* () {
      const { workflow, executionId } = yield* body;
      const engine = yield* WorkflowEngine.WorkflowEngine;
      const result = yield* engine.poll(workflowNamed(workflow) as never, String(executionId));
      return json(
        Option.match(result, {
          onNone: () => "none",
          onSome: (value: {
            readonly _tag: string;
            readonly failed?: boolean | undefined;
            readonly exit?: { readonly _tag: string } | undefined;
          }) =>
            value._tag === "Complete"
              ? `Complete:${value.exit?._tag}`
              : `Suspended${value.failed === true ? ":failed" : ""}`,
        }),
      );
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "GET",
    "/__records/calls",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return json(yield* sql`SELECT key, at FROM probe_calls ORDER BY id`);
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "POST",
    "/__records/take",
    Effect.andThen(
      recorder.reconcile,
      Effect.sync(() => json(recorder.take() ?? { runs: [], steps: [], dropped: 0 })),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/__records/cancel",
    Effect.flatMap(body, (ref) => recorder.cancel(ref as unknown as RunRef)).pipe(
      Effect.map(json),
      Effect.orDie,
    ),
  ),
  HttpRouter.add(
    "POST",
    "/__records/rerun",
    Effect.flatMap(body, (ref) => recorder.rerun(ref as unknown as RunRef)).pipe(
      Effect.map(json),
      Effect.orDie,
    ),
  ),
  HttpRouter.add(
    "POST",
    "/__records/run-job",
    Effect.flatMap(body, ({ name }) => recorder.runJob(String(name))).pipe(
      Effect.map(json),
      Effect.orDie,
    ),
  ),
  HttpRouter.add(
    "POST",
    "/__records/clock-messages",
    Effect.gen(function* () {
      const { executionId } = yield* body;
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        readonly n: number;
      }>`SELECT count(*) AS n FROM cluster_messages WHERE entity_type = ${CLOCK_ENTITY} AND entity_id = ${String(executionId)}`;
      return json({ entityType: CLOCK_ENTITY, messages: rows[0]?.n ?? 0 });
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "GET",
    "/__records/apps-runs",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return json(
        yield* sql`SELECT workflow, execution_id, payload FROM apps_runs ORDER BY workflow`,
      );
    }).pipe(Effect.catchCause((cause) => Effect.succeed(json({ error: String(cause) })))),
  ),
  HttpRouter.add(
    "POST",
    "/__records/chatty",
    Effect.as(
      Effect.forEach(
        Array.from({ length: 2_500 }, (_, i) => i),
        (i) => Effect.logInfo(`chatty ${i}`),
        { discard: true },
      ).pipe(Effect.provideService(Scheduler.PreventSchedulerYield, true)),
      json({ logged: 2_500 }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/__records/registered",
    Effect.sync(() => json({ workflows: recorder.workflows(), jobs: recorder.jobs() })),
  ),
);

export const app = Layer.mergeAll(Workflows, Jobs, Routes).pipe(
  Layer.provideMerge(recorder.layer),
  Layer.provide(Storage),
);
