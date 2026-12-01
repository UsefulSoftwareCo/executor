// #region long-work
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";

declare const scoreBatch: (batch: number) => Effect.Effect<void>;

export const Rescore = Workflow.make("Rescore", {
  payload: { batches: Schema.Finite },
  idempotencyKey: ({ batches }) => `rescore-${batches}`,
});

// Each batch is one activity of a few seconds' work at most, stored when it ends. The durable
// pause after it lets the host's wake answer; a later wake runs the next batch, so no single
// call computes for long, and a stopped copy resumes at the next batch.
export const RescoreLive = Rescore.toLayer(({ batches }) =>
  Effect.forEach(
    Array.from({ length: batches }, (_, i) => i),
    (i) =>
      Activity.make({ name: `batch-${i}`, execute: scoreBatch(i) }).pipe(
        Effect.andThen(DurableClock.sleep({ name: `after-${i}`, duration: Duration.seconds(1) })),
      ),
    { discard: true },
  ),
);

// A tool starts the run and answers at once: `discard: true` does not wait for it to end.
export const startRescore = Rescore.execute({ batches: 40 }, { discard: true });
// #endregion long-work
