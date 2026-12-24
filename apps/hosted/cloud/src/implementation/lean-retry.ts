import { BuildMemoryExceeded } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";

export const leanAfterMemory = <A, E, R>(
  compile: (lean: boolean) => Effect.Effect<A, E | BuildMemoryExceeded, R>,
) =>
  compile(false).pipe(
    Effect.catchIf(Schema.is(BuildMemoryExceeded), () =>
      Effect.annotateCurrentSpan("build.memory_retry", true).pipe(Effect.andThen(compile(true))),
    ),
  );
