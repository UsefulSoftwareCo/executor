import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { idleHost, letGos, pause, starts } from "../testing/idle-host.ts";
import declarations from "./idle-let-go.verifies.ts";

// external: workerd restarts an app host object after about ten quiet seconds, so in a longer hold the object that starts it is not the one that ends it, as with Cloud's 30 s hold.
const HOLD_MS = 16_000;
const limits = { idleGapMs: 500, idleHoldMs: HOLD_MS };

tests(declarations, {
  "idle-copy-let-go-once-across-host-restart": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* idleHost(limits);
        const first = yield* host.call();
        expect(first.status).toBe(200);
        yield* pause(HOLD_MS * 2 + 4_000);
        const records = yield* host.records;
        const letGo = letGos(records, first.at);
        expect(letGo, JSON.stringify(records)).toHaveLength(1);
        expect(letGo[0]!.errorTag).toBe("Idle");
        expect(letGo[0]!.errorMessage).toContain("the platform restarted this app host object");
        expect(letGo[0]!.startedAt - first.at).toBeGreaterThanOrEqual(HOLD_MS - 1_000);
        expect(letGo[0]!.startedAt - first.at).toBeLessThan(HOLD_MS + 4_000);
        expect(starts(records, first.at)).toEqual([]);
        const second = yield* host.call();
        expect(second.status).toBe(200);
        const started = starts(yield* host.records, second.at);
        expect(started.map((row) => row.errorTag)).toEqual(["AfterIdle"]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "wake-after-an-idle-let-go-starts-the-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* idleHost(limits);
        const wakeIn = HOLD_MS + 8_000;
        const first = yield* host.call(wakeIn);
        expect(first.status).toBe(200);
        yield* pause(wakeIn + 4_000);
        const records = yield* host.records;
        const letGo = letGos(records, first.at);
        const woken = records.filter((row) => row.kind === "wake" && row.startedAt > first.at);
        expect(
          letGo.map((row) => row.errorTag),
          JSON.stringify(records),
        ).toEqual(["Idle"]);
        expect(woken.map((row) => [row.via, row.outcome])).toEqual([["alarm", "ok"]]);
        expect(woken[0]!.startedAt - first.at).toBeGreaterThanOrEqual(wakeIn - 1_000);
        expect(letGo[0]!.startedAt).toBeLessThan(woken[0]!.startedAt);
        expect(starts(records, first.at).map((row) => row.errorTag)).toEqual(["AfterIdle"]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
