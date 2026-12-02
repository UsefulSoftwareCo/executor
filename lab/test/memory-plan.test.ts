import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { runtimeStorageNeeds } from "../src/contracts/memory-storage.ts";
import {
  measuredNeeds,
  memoryPlan,
  unitMemoryPlan,
  withinShare,
} from "../src/implementation/memory-plan.ts";
import declarations from "./memory-plan.verifies.ts";

const kind = Schema.Literals(["local", "cloud", "self-host"]);
const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
const expectedNeed = (workers: number, kinds: ReadonlyArray<"local" | "cloud" | "self-host">) => {
  const unique = [...new Set(kinds)];
  const perWorker = Math.max(...unique.map((kind) => measuredNeeds.perWorkerMb[kind]));
  const products = unique
    .filter((kind) => kind !== "local")
    .reduce((sum, kind) => sum + measuredNeeds.productMb[kind], 0);
  return Math.ceil(
    (measuredNeeds.baseMb + workers * perWorker + products) * measuredNeeds.headroom,
  );
};

tests(declarations, {
  "refuses-what-does-not-fit": property(
    {
      workers: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })),
      journeys: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 })),
      kinds: Schema.Array(kind).check(Schema.isBetweenLength(1, 3)),
      availableMb: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 70000 })),
    },
    ({ workers, journeys, kinds, availableMb }) =>
      Effect.sync(() => {
        const plan = memoryPlan(measuredNeeds, { workers, journeys, kinds, availableMb });
        const used = Math.max(1, Math.min(workers, journeys));
        const need = expectedNeed(used, kinds);
        expect(plan.workers).toBe(used);
        expect(plan.needMb).toBe(need);
        expect(plan.fits).toBe(need <= availableMb);
        if (plan.fits) return;
        expect(plan.message).toContain(`about ${gb(need)} of memory with ${used} `);
        expect(plan.message).toContain(`This machine has ${gb(availableMb)} available.`);
        expect(plan.message).toContain(measuredNeeds.measuredOn);
        const fitting = Array.from({ length: used - 1 }, (_, index) => used - 1 - index).find(
          (fewer) => expectedNeed(fewer, kinds) <= availableMb,
        );
        if (fitting === undefined) {
          expect(plan.message).toContain("Not even one worker fits");
          if (used === 1)
            expect(plan.message).toContain(`use a machine with at least ${gb(need)} available.`);
          else
            expect(plan.message).toContain(
              `this run needs a machine with at least ${gb(need)} available with ${used} workers, and one worker (--workers 1) would fit in ${gb(expectedNeed(1, kinds))}.`,
            );
        } else {
          expect(plan.message).toContain(`(--workers ${fitting})`);
          expect(expectedNeed(fitting + 1, kinds)).toBeGreaterThan(availableMb);
        }
      }),
  ),
  "plans-a-unit-once": property(
    {
      workers: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 })),
      journeys: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
      kinds: Schema.Array(kind).check(Schema.isBetweenLength(1, 3)),
      parallel: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
      availableMb: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 70000 })),
      shareMb: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 40000 })),
    },
    ({ workers, journeys, kinds, parallel, availableMb, shareMb }) =>
      Effect.sync(() => {
        const run = { workers, journeys, kinds };
        const each = expectedNeed(Math.min(workers, journeys), kinds);
        const unit = unitMemoryPlan(measuredNeeds, { run, parallel, availableMb });
        expect(unit.shareMb).toBe(each);
        expect(unit.fits).toBe(parallel * each <= availableMb);
        expect(unit.mostParallel).toBe(Math.floor(availableMb / each));
        if (!unit.fits) {
          expect(unit.message).toContain(
            `${parallel} runs side by side need about ${gb(parallel * each)}`,
          );
          expect(unit.message).toContain(`this machine has ${gb(availableMb)} available`);
        }
        const own = withinShare(measuredNeeds, run, shareMb);
        expect(own.fits).toBe(each <= shareMb);
        if (!own.fits) {
          expect(own.message).toContain(`planned with a share of ${gb(shareMb)}`);
          expect(own.message).toContain(`about ${gb(each)} of memory`);
          expect(own.message).not.toContain("This machine has");
        }
      }),
  ),
  "plans-cloud-at-its-whole-suite-peak": property(
    {
      workers: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 })),
      availableMb: Schema.Int.check(Schema.isBetween({ minimum: 12000, maximum: 15000 })),
    },
    ({ workers, availableMb }) =>
      Effect.sync(() => {
        expect(measuredNeeds.productMb.cloud).toBe(11000 + runtimeStorageNeeds.cloudMb);
        const plan = memoryPlan(measuredNeeds, {
          workers,
          journeys: 360,
          kinds: ["local", "cloud", "self-host"],
          availableMb,
        });
        expect(plan.fits).toBe(false);
        if (plan.fits) return;
        expect(plan.message).toContain(`for Cloud`);
        expect(plan.message).toMatch(/a machine with at least \d+\.\d GB available/u);
      }),
  ),
});
