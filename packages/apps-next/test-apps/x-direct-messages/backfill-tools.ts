import { Session } from "apps";
import { Clock, Effect, Option, Schedule, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { WorkflowEngine } from "effect/workflow";
import { Backfill } from "./backfill.ts";
import { lastPage } from "./sync.ts";

export const BackfillStatus = Schema.Struct({
  generation: Schema.NullOr(Schema.Finite),
  state: Schema.Literals(["never", "running", "cancelled", "done", "failed"]),
  pages: Schema.Finite,
  events: Schema.Finite,
  complete: Schema.Boolean,
});
export type BackfillStatus = typeof BackfillStatus.Type;

const dependencies = [SqlClient.SqlClient, WorkflowEngine.WorkflowEngine, HttpClient.HttpClient];

export const StartBackfill = Tool.make("start_backfill", {
  description:
    "Copy the caller's whole X message history into the app, a page at a time within X's rate limit, sleeping until the limit resets. Starting again after a cancel goes on from the last page fetched.",
  success: BackfillStatus,
  failure: Session.NoSession,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const GetBackfillStatus = Tool.make("backfill_status", {
  description: "Where the caller's backfill stands.",
  success: BackfillStatus,
  failure: Session.NoSession,
  dependencies,
}).annotate(Tool.Readonly, true);

export const CancelBackfill = Tool.make("cancel_backfill", {
  description:
    "Stop the caller's backfill. What it fetched stays; start_backfill goes on from there.",
  success: BackfillStatus,
  failure: Session.NoSession,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const BackfillTools = Toolkit.make(StartBackfill, GetBackfillStatus, CancelBackfill);

interface RunRow {
  readonly generation: number;
  readonly execution_id: string;
  readonly state: "running" | "cancelled" | "done" | "failed";
}

const latestRun = (ownerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<RunRow>`
      SELECT generation, execution_id, state FROM backfill_runs
      WHERE owner_id = ${ownerId} ORDER BY generation DESC LIMIT 1`;
    const run = rows[0];
    if (run === undefined || run.state !== "running") return run;
    const result = yield* Backfill.poll(run.execution_id);
    if (Option.isNone(result) || result.value._tag !== "Complete") return run;
    const state = result.value.exit._tag === "Success" ? "done" : "failed";
    yield* sql`UPDATE backfill_runs SET state = ${state} WHERE owner_id = ${ownerId} AND generation = ${run.generation}`;
    return { ...run, state } satisfies RunRow;
  });

const status = (ownerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const run = yield* latestRun(ownerId);
    const counts = (yield* sql<{ pages: number; events: number }>`
      SELECT count(*) AS pages, coalesce(sum(events), 0) AS events FROM backfill_pages WHERE owner_id = ${ownerId}`)[0];
    const last = yield* lastPage(ownerId);
    return {
      generation: run?.generation ?? null,
      state: run?.state ?? "never",
      pages: counts?.pages ?? 0,
      events: counts?.events ?? 0,
      complete: last !== undefined && last.next_token === null,
    } satisfies BackfillStatus;
  });

const start = (ownerId: string) =>
  Effect.gen(function* () {
    const run = yield* latestRun(ownerId);
    if (run?.state === "running") return yield* status(ownerId);
    const generation = (run?.generation ?? 0) + 1;
    const executionId = yield* Backfill.execute({ ownerId, generation }, { discard: true });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO backfill_runs (owner_id, generation, execution_id, state, started_at)
               VALUES (${ownerId}, ${generation}, ${executionId}, 'running', ${yield* Clock.currentTimeMillis})`;
    return yield* status(ownerId);
  });

const cancel = (ownerId: string) =>
  Effect.gen(function* () {
    const run = yield* latestRun(ownerId);
    if (run?.state === "running") {
      yield* Backfill.interrupt(run.execution_id);
      const stopped = yield* Backfill.poll(run.execution_id).pipe(
        Effect.flatMap((result) =>
          Option.isSome(result) && result.value._tag === "Complete"
            ? Effect.succeed(true)
            : Effect.fail("still running" as const),
        ),
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 150 }),
        Effect.orElseSucceed(() => false),
      );
      if (stopped) {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE backfill_runs SET state = 'cancelled' WHERE owner_id = ${ownerId} AND generation = ${run.generation}`;
      }
    }
    return yield* status(ownerId);
  });

const asCaller = <A, E, R>(work: (ownerId: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { user } = yield* Session.current;
    return yield* work(user.id).pipe(Effect.orDie);
  });

export const BackfillToolsLive = BackfillTools.toLayer({
  start_backfill: () => asCaller(start),
  backfill_status: () => asCaller(status),
  cancel_backfill: () => asCaller(cancel),
});
