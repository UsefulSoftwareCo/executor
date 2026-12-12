import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type Due, named, statelessHost } from "../testing/stateless-host.ts";
import declarations from "./stateless-wakes.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

tests(declarations, {
  "wake-runs-at-the-reported-time-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        yield* promise(() => host.json("POST", "/hold?ms=750"));
        const before = host.observed().wakes.length;
        const from = host.now();
        const { at } = yield* promise(() =>
          host.json<{ readonly at: number }>("POST", "/schedule?in=2000"),
        );
        const endedAt = yield* promise(() =>
          host.observedUntil((seen) => seen.wakes[before]?.endedAt ?? undefined, 10_000),
        );
        expect(endedAt, host.output()).toBeDefined();
        const done = yield* promise(() => host.json<ReadonlyArray<Due>>("GET", "/due"));
        expect(done[0]?.doneAt, host.output()).toBeGreaterThanOrEqual(at);
        yield* promise(() => host.pause(4_000));
        const wakes = named(yield* promise(() => host.records()), "wake").filter(
          (row) => row.startedAt >= from,
        );
        expect(
          wakes.map((row) => [row.via, row.outcome, row.startedAt >= at - 50]),
          host.output(),
        ).toEqual([["alarm", "ok", true]]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "wake-reported-during-a-wake-is-kept": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        yield* promise(() => host.json("POST", "/hold?ms=3000"));
        const before = host.observed().wakes.length;
        yield* promise(() => host.json("POST", "/queue"));
        const holding = yield* promise(() =>
          host.observedUntil(
            (seen) => (seen.wakes.length > before ? seen.wakes[before] : undefined),
            10_000,
          ),
        );
        expect(holding, host.output()).toBeDefined();
        const { at } = yield* promise(() =>
          host.json<{ readonly at: number }>("POST", "/schedule?in=1500"),
        );
        expect(host.observed().wakes[before]?.endedAt, host.output()).toBeNull();
        const next = yield* promise(() =>
          host.observedUntil(
            (seen) =>
              seen.wakes[before + 1]?.endedAt == null ? undefined : seen.wakes[before + 1],
            15_000,
          ),
        );
        expect(next, JSON.stringify(host.observed().wakes)).toBeDefined();
        const due = yield* promise(() => host.json<ReadonlyArray<Due>>("GET", "/due"));
        const scheduled = due.find((each) => each.at === at);
        expect(scheduled?.doneAt, host.output()).toBeGreaterThanOrEqual(at);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "one-wake-at-a-time-across-a-deploy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        yield* promise(() => host.json("POST", "/hold?ms=2500"));
        const before = host.observed().wakes.length;
        yield* promise(() => host.json("POST", "/queue"));
        const holding = yield* promise(() =>
          host.observedUntil(
            (seen) => (seen.wakes.length > before ? seen.wakes[before] : undefined),
            10_000,
          ),
        );
        expect(holding, host.output()).toBeDefined();
        yield* promise(() => host.json("POST", "/hold?ms=1000"));
        const deployed = yield* promise(() => host.redeploy());
        expect(deployed.ok, host.output()).toBe(true);
        const seen = host.observed();
        expect(seen.wakes.length, host.output()).toBeGreaterThanOrEqual(before + 2);
        expect(seen.mostWaking, JSON.stringify(seen.wakes)).toBe(1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
