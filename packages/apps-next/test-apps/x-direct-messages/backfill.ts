import { Clock, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { fetchPage, lastPage, PageOutcome } from "./sync.ts";

export const BackfillResult = Schema.Struct({ pages: Schema.Finite, events: Schema.Finite });

export const Backfill = Workflow.make("Backfill", {
  payload: { ownerId: Schema.String, generation: Schema.Finite },
  success: BackfillResult,
  idempotencyKey: ({ ownerId, generation }) => `${ownerId}:${generation}`,
});

const Start = Schema.Struct({
  page: Schema.Finite,
  token: Schema.NullOr(Schema.String),
  done: Schema.Boolean,
  waitUntil: Schema.NullOr(Schema.Finite),
  at: Schema.Finite,
});

const resumePoint = (ownerId: string) =>
  Effect.gen(function* () {
    const last = yield* lastPage(ownerId);
    const at = yield* Clock.currentTimeMillis;
    if (last === undefined) return { page: 0, token: null, done: false, waitUntil: null, at };
    return {
      page: last.page + 1,
      token: last.next_token,
      done: last.next_token === null,
      waitUntil: last.rate_remaining === 0 ? last.rate_reset_at : null,
      at,
    };
  });

const untilReset = (resetAtSeconds: number, at: number) =>
  Duration.millis(Math.max(0, resetAtSeconds * 1000 - at) + 1000);

const totals = (ownerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ pages: number; events: number }>`
      SELECT count(*) AS pages, coalesce(sum(events), 0) AS events FROM backfill_pages WHERE owner_id = ${ownerId}`;
    return rows[0] ?? { pages: 0, events: 0 };
  });

export const BackfillLive = Backfill.toLayer(({ ownerId }) =>
  Effect.gen(function* () {
    const start = yield* Activity.make({
      name: "resume-point",
      success: Start,
      execute: resumePoint(ownerId).pipe(Effect.orDie),
    });
    let step = 0;
    if (start.waitUntil !== null)
      yield* DurableClock.sleep({
        name: `wait-${step++}`,
        duration: untilReset(start.waitUntil, start.at),
      });
    let page = start.page;
    let token = start.token;
    let done = start.done;
    while (!done) {
      const outcome = yield* Activity.make({
        name: `page-${page}-${step++}`,
        success: PageOutcome,
        execute: fetchPage(ownerId, page, token).pipe(Effect.orDie),
      });
      if (outcome.kind === "limited") {
        yield* DurableClock.sleep({
          name: `wait-${step++}`,
          duration: untilReset(outcome.resetAt, outcome.at),
        });
        continue;
      }
      page += 1;
      token = outcome.nextToken;
      done = token === null;
      if (!done && outcome.remaining === 0 && outcome.resetAt !== null)
        yield* DurableClock.sleep({
          name: `wait-${step++}`,
          duration: untilReset(outcome.resetAt, outcome.at),
        });
    }
    return yield* Activity.make({
      name: "totals",
      success: BackfillResult,
      execute: totals(ownerId).pipe(Effect.orDie),
    });
  }),
);
