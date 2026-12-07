import { Effect, Schedule } from "effect";
import { traceFailure } from "@executor-js/telemetry/failed-span";
import type { Executor } from "../contracts/executor.ts";
import { ScheduleHostReady } from "../contracts/schedule-worker.ts";

const batch = 32;

export const deliverEvents = (executor: { readonly events: Pick<Executor["events"], "deliver"> }) =>
  Effect.gen(function* () {
    yield* Effect.flatten(ScheduleHostReady);
    yield* executor.events.deliver({ maxDeliveries: batch }).pipe(
      Effect.repeat({ while: (more) => more }),
      Effect.withTracerEnabled(false),
      traceFailure("events.dispatch"),
      Effect.catchCause((cause) => Effect.logError("Event delivery failed", cause)),
      Effect.repeat(Schedule.spaced("2 seconds")),
    );
  });
