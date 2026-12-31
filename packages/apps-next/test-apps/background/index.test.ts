import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Schema } from "effect";
import { app } from "./index.ts";

const Events = Schema.Array(
  Schema.Struct({ kind: Schema.String, detail: Schema.String, version: Schema.String }),
);

it.effect(
  "a nap ends after its sleep, a failing step is retried after its pauses, the job ticks",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        migrations: new URL("./migrations", import.meta.url),
        now: new Date("2026-11-27T12:00:00.000Z"),
      });
      const events = Effect.flatMap(test.callTool("events", {}, { as: "u1" }), (call) =>
        Schema.decodeUnknownEffect(Events)(call.structured),
      );
      yield* test.callTool("start_nap", { id: "n1", seconds: 30 }, { as: "u1" });
      yield* test.callTool("start_retry", { id: "r1", failures: 2 }, { as: "u1" });
      yield* test.advance("5 seconds");
      expect((yield* events).filter((e) => e.kind === "nap-ended")).toEqual([]);
      yield* test.advance("40 seconds");
      const all = yield* events;
      expect(all.filter((e) => e.kind === "nap-ended").map((e) => e.detail)).toEqual(["n1"]);
      expect(all.filter((e) => e.kind === "step-attempt").map((e) => e.detail)).toEqual([
        "r1:1",
        "r1:2",
        "r1:3",
      ]);
      expect(all.filter((e) => e.kind === "step-done").map((e) => e.detail)).toEqual(["r1"]);
      expect(all.filter((e) => e.kind === "tick").length).toBeGreaterThanOrEqual(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "a burn answers its result, and a burn queued for the tick runs once on the next tick",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        migrations: new URL("./migrations", import.meta.url),
        now: new Date("2026-11-27T12:00:05.000Z"),
      });
      const burned = yield* test.callTool("burn", { rounds: 1000 }, { as: "u1" });
      expect(burned.structured).toMatchObject({ rounds: 1000, result: expect.any(Number) });
      yield* test.callTool("burn_on_tick", { rounds: 1000 }, { as: "u1" });
      yield* test.advance("50 seconds");
      const all = yield* Effect.flatMap(test.callTool("events", {}, { as: "u1" }), (call) =>
        Schema.decodeUnknownEffect(Events)(call.structured),
      );
      expect(all.filter((e) => e.kind === "burn").map((e) => e.detail)).toEqual([
        `1000:${(burned.structured as { result: number }).result}`,
      ]);
      const tickBurns = all.filter((e) => e.kind === "tick-burn");
      expect(tickBurns).toHaveLength(1);
      expect(tickBurns[0]!.detail).toMatch(/^2026-11-27T12:00:20\.000Z:1000:\d+$/u);
    }).pipe(Effect.scoped),
);

it.effect("once the app is made, its job already has its first run scheduled", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
      now: new Date("2026-11-27T12:00:05.000Z"),
    });
    const runs = yield* test.sql<{
      at: number;
    }>`SELECT deliver_at AS at FROM cluster_messages WHERE entity_type = 'ClusterCron/tick' AND tag = 'run'`;
    expect(runs.map((run) => new Date(run.at).toISOString())).toEqual(["2026-11-27T12:00:20.000Z"]);
  }).pipe(Effect.scoped),
);
