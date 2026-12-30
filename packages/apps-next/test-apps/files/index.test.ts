import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

for (const how of ["sink", "append"] as const) {
  it.effect(
    `an 8 MiB file written as ${how === "sink" ? "a sink" : "128 appends"} comes back whole, quickly`,
    () =>
      Effect.gen(function* () {
        const test = yield* Testing.make(app, {});
        const started = Date.now();
        const response = yield* test.fetch(`/write?how=${how}`, {
          as: "u1",
          init: { method: "POST" },
        });
        expect(yield* Effect.promise(() => response.json())).toEqual({
          size: 8 * 1024 * 1024,
          ok: true,
        });
        expect(Date.now() - started).toBeLessThan(5_000);
      }).pipe(Effect.scoped),
  );
}

it.effect("an 8 MiB request body spooled through a sink comes back whole, quickly", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {});
    const started = Date.now();
    const response = yield* test.fetch("/write?how=body", {
      as: "u1",
      init: { method: "POST", body: "x".repeat(8 * 1024 * 1024) },
    });
    expect(yield* Effect.promise(() => response.json())).toEqual({
      size: 8 * 1024 * 1024,
      ok: true,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  }).pipe(Effect.scoped),
);

it.effect("a ranged read of a file returns those bytes", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {});
    const response = yield* test.fetch("/write?how=range", { as: "u1", init: { method: "POST" } });
    expect(yield* Effect.promise(() => response.json())).toEqual({ size: 10, ok: true });
  }).pipe(Effect.scoped),
);

it.effect("the tools write each way, plant a secret and read it back", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {});
    for (const how of ["sink", "append", "range", "unknown-length"] as const) {
      const call = yield* test.callTool("exercise", { how }, { as: "u1" });
      expect(call.structured).toMatchObject({ how, ok: true });
    }
    yield* test.callTool("plant", { secret: "s3cret" }, { as: "u1" });
    const look = yield* test.callTool("look", {}, { as: "u1" });
    expect(look.structured).toEqual({ secret: "s3cret", root: ["secret.txt"] });
  }).pipe(Effect.scoped),
);

it.effect("burst writes one file again and again, and progress reads how far long_append got", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {});
    expect((yield* test.callTool("burst", { count: 3 }, { as: "u1" })).structured).toEqual([
      "ok",
      "ok",
      "ok",
    ]);
    expect((yield* test.callTool("progress", {}, { as: "u1" })).structured).toEqual({
      marked: 0,
      size: null,
      error: null,
    });
  }).pipe(Effect.scoped),
);
