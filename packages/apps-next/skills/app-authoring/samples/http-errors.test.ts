import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./http-errors.ts";

it.effect("an array of errors keeps each status; one union of them answers 500", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {});
    expect((yield* test.fetch("/api/inbox", { as: "u1" })).status).toBe(401);
    expect((yield* test.fetch("/api/inbox-wrong", { as: "u1" })).status).toBe(500);
  }).pipe(Effect.scoped),
);
