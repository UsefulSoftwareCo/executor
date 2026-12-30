import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { SettingsRoute } from "./settings.ts";

it.effect("a setting's text is read as a number and a length of time", () =>
  Effect.gen(function* () {
    const app = yield* Testing.make(SettingsRoute, {
      settings: { TIME_ZONE: "Europe/London", BATCH_SIZE: "20", POLL_EVERY: "90 seconds" },
    });
    const response = yield* app.fetch("/settings", { as: "u1" });
    expect(yield* Effect.promise(() => response.json())).toEqual({
      zone: "Europe/London",
      batchSize: 20,
      pollEveryMs: 90_000,
    });
  }).pipe(Effect.scoped),
);

it.effect("a setting nobody has set reads as its declared default", () =>
  Effect.gen(function* () {
    const app = yield* Testing.make(SettingsRoute, {});
    const response = yield* app.fetch("/settings", { as: "u1" });
    expect(yield* Effect.promise(() => response.json())).toEqual({
      zone: "UTC",
      batchSize: 50,
      pollEveryMs: 300_000,
    });
  }).pipe(Effect.scoped),
);
