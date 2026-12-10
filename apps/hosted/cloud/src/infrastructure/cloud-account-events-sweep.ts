import type { StorageError } from "@executor-js/sdk/core";
import { Context, Effect, Exit, Layer } from "effect";

export type OverdueAccountEvents = Effect.Effect<ReadonlyArray<string>, StorageError> | undefined;

export const CloudOverdueAccountEvents = Context.Reference<
  Effect.Effect<OverdueAccountEvents> | undefined
>("executor/cloud/CloudOverdueAccountEvents", { defaultValue: () => undefined });

const ringOverdue = <ROut, LE, RIn>(product: Layer.Layer<ROut, LE, RIn>) =>
  Effect.gen(function* () {
    const ringed = yield* Effect.exit(
      Effect.gen(function* () {
        const sweep = yield* CloudOverdueAccountEvents;
        if (sweep === undefined) return [];
        const overdue = yield* sweep;
        return overdue === undefined ? [] : yield* overdue;
      }).pipe(
        Effect.provide(product),
        Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
      ),
    );
    if (Exit.isFailure(ringed))
      yield* Effect.logWarning("Executor could not ring apps for overdue account events", {
        cause: ringed.cause,
      });
    else
      yield* Effect.annotateCurrentSpan(
        "executor.account_events.overdue_apps",
        ringed.value.length,
      );
  }).pipe(Effect.withSpan("apps-host.account_events.overdue"));

export const withOverdueAccountEvents = <A, E, R, ROut, LE, RIn>(
  job: Effect.Effect<A, E, R>,
  product: Layer.Layer<ROut, LE, RIn>,
) =>
  Effect.all([Effect.exit(job), ringOverdue(product)], { concurrency: 2 }).pipe(
    Effect.flatMap(([exit]) => exit),
  );
