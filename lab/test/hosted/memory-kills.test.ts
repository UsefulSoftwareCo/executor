import { expect } from "@effect/vitest";
import { hostedProduct, property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { memoryKillContainer } from "../../src/implementation/memory-kill-containers.ts";
import { markMemoryKills, memoryKillsSince } from "../../src/implementation/memory-kills.ts";
import declarations from "./memory-kills.verifies.ts";

const once = { runs: 1, maxShrinks: 0 };

tests(declarations, {
  "a-child-killed-in-the-run-counts": property(
    {},
    () =>
      Effect.gen(function* () {
        if (hostedProduct() !== "self-host") return;
        const run = yield* memoryKillContainer("loses-a-child");
        const { signal, own } = yield* run.first;
        expect(signal).toBe("SIGKILL");
        expect(own.count).toBe(1);
        expect(own.places).toEqual([
          "1 in the run's own cgroup /, which holds every journey of the run",
        ]);
      }),
    once,
  ),
  "a-killed-container-of-the-run-counts": property(
    {},
    () =>
      Effect.gen(function* () {
        if (hostedProduct() !== "self-host") return;
        const mark = markMemoryKills();
        const names = yield* Effect.scoped(
          Effect.gen(function* () {
            const [unharmed, child, main] = yield* Effect.all(
              [
                memoryKillContainer("watches"),
                memoryKillContainer("loses-a-child"),
                memoryKillContainer("is-killed"),
              ],
              { concurrency: 3 },
            );
            expect((yield* child.first).signal).toBe("SIGKILL");
            expect(yield* main.exitCode).toBe(137);
            return { unharmed: unharmed.name, child: child.name, main: main.name };
          }),
        );
        const { count, places } = memoryKillsSince(mark);
        const placesOf = (name: string) => places.filter((place) => place.includes(name));
        expect(count).toBeGreaterThanOrEqual(2);
        expect(placesOf(names.child)).toEqual([
          `in the container ${names.child}, which this journey started`,
        ]);
        expect(placesOf(names.main)).toHaveLength(1);
        expect(placesOf(names.unharmed)).toEqual([]);
      }),
    once,
  ),
  "a-kill-elsewhere-does-not-count": property(
    {},
    () =>
      Effect.gen(function* () {
        if (hostedProduct() !== "self-host") return;
        const run = yield* memoryKillContainer("watches");
        const elsewhere = yield* memoryKillContainer("is-killed");
        expect(yield* elsewhere.exitCode).toBe(137);
        const { own, machine } = yield* run.next;
        expect(machine.count).toBeGreaterThanOrEqual(1);
        expect(own).toEqual({ count: 0, suspected: 0, places: [], lines: [] });
      }),
    once,
  ),
});
