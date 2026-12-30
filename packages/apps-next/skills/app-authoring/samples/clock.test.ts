// #region clock
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Clock, Effect, Layer } from "effect";

it.effect("a test about a time of day sets the clock itself", () =>
  Effect.gen(function* () {
    // The clock starts at the real time the test runs, so a test about Friday at 17:00
    // must say so, or it passes on some days and fails on others.
    yield* Testing.make(Layer.empty, { now: new Date("2026-11-27T16:59:00Z") });
    expect(new Date(yield* Clock.currentTimeMillis).toISOString()).toBe("2026-11-27T16:59:00.000Z");
  }).pipe(Effect.scoped),
);
// #endregion clock
