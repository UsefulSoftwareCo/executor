/** Version 1: a workflow that sleeps, and a scheduled job. Version 2 has neither. */
import { Cron, DateTime, Effect, Layer, Schema } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { record, Runs } from "../shared.ts";

const Legacy = Workflow.make("Legacy", {
  payload: { id: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
});

export const app = Layer.mergeAll(
  Runs,
  Legacy.toLayer(({ id }) =>
    Effect.gen(function* () {
      yield* Activity.make({
        name: "began",
        execute: record("legacy-began", id).pipe(Effect.orDie),
      });
      yield* DurableClock.sleep({ name: "nap", duration: "6 seconds" });
      yield* Activity.make({
        name: "ended",
        execute: record("legacy-ended", id).pipe(Effect.orDie),
      });
      return id;
    }),
  ),
  ClusterCron.make({
    name: "legacy-job",
    cron: Cron.parseUnsafe("*/5 * * * * *", "UTC"),
    execute: Effect.flatMap(ClusterCron.CurrentScheduledTime, (at) =>
      record("legacy-job", DateTime.formatIso(at)),
    ).pipe(Effect.orDie),
    calculateNextRunFromPrevious: true,
  }),
  HttpRouter.add(
    "GET",
    "/start/:id",
    Effect.flatMap(HttpRouter.params, ({ id }) =>
      Legacy.execute({ id: id! }, { discard: true }),
    ).pipe(Effect.as(HttpServerResponse.text("started")), Effect.orDie),
  ),
);
