import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { makeResidencyHost } from "../testing/residency-host.ts";
import declarations from "./app-worker-residency.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

tests(declarations, {
  "idle-and-capacity-unload": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* makeResidencyHost({ appWorkers: 2, appWorkerIdleSeconds: 2 });
        const a = yield* host.deployApp("a");
        const b = yield* host.deployApp("b");
        const c = yield* host.deployApp("c");

        const a1 = yield* promise(() => host.identity(a.app));
        const a2 = yield* promise(() => host.identity(a.app));
        expect(a1.calls).toBe(1);
        expect(a2.instanceId).toBe(a1.instanceId);
        expect(a2.calls).toBe(2);

        const slowA = host.identity(a.app, 2_200);
        yield* promise(() => host.pause(150));
        const overlapA = yield* promise(() => host.identity(a.app));
        const b1 = yield* promise(() => host.identity(b.app));
        const c1 = yield* promise(() => host.identity(c.app));
        const slowADone = yield* promise(() => slowA);
        expect(overlapA.instanceId).toBe(a1.instanceId);
        expect(slowADone.instanceId).toBe(a1.instanceId);
        expect(b1.calls).toBe(1);
        expect(c1.calls).toBe(1);

        yield* promise(() => host.pause(2_800));
        const aAfterIdle = yield* promise(() => host.identity(a.app));
        expect(aAfterIdle.instanceId).not.toBe(a1.instanceId);
        expect(aAfterIdle.calls).toBe(1);

        const aRecords = yield* promise(() => host.records(a.app));
        const coldStarts = aRecords.filter(
          (row) => row.name === "starting" && row.start === "cold",
        );
        expect(coldStarts.length).toBeGreaterThanOrEqual(1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "zero-idle-keeps-capacity-only": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* makeResidencyHost({ appWorkers: 2, appWorkerIdleSeconds: 0 });
        const a = yield* host.deployApp("z_a");
        const b = yield* host.deployApp("z_b");
        const c = yield* host.deployApp("z_c");

        const a1 = yield* promise(() => host.identity(a.app));
        yield* promise(() => host.pause(250));
        const b1 = yield* promise(() => host.identity(b.app));

        yield* promise(() => host.pause(1_200));
        const aStillWarm = yield* promise(() => host.identity(a.app));
        expect(aStillWarm.instanceId).toBe(a1.instanceId);
        expect(aStillWarm.calls).toBe(2);

        yield* promise(() => host.pause(250));
        const c1 = yield* promise(() => host.identity(c.app));
        expect(c1.calls).toBe(1);
        yield* promise(() => host.pause(1_500));
        const bAfterCap = yield* promise(() => host.identity(b.app));
        expect(bAfterCap.instanceId).not.toBe(b1.instanceId);
        expect(bAfterCap.calls).toBe(1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
