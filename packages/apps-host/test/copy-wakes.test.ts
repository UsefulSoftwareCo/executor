import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { copyHost, type CopyHost, letGos, limits, startsAfter } from "../testing/copy-host.ts";
import declarations from "./copy-wakes.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const letGoWithin = (host: CopyHost, index: number, withinMs: number) =>
  Effect.gen(function* () {
    const letGo = yield* promise(() => host.until((records) => letGos(records)[index], withinMs));
    expect(letGo, host.output()).toBeDefined();
    return letGo!;
  });

tests(declarations, {
  "late-wake-from-a-replaced-copy-is-dropped": property(
    {},
    () =>
      Effect.gen(function* () {
        const AHEAD_MS = 10_000;
        const PAUSE_MS = 6_000;
        const host = yield* copyHost({
          copySubrequests: limits,
          setWakePause: { beyondMs: PAUSE_MS, pauseMs: PAUSE_MS },
        });
        const { at, answer } = host.wakeAhead(AHEAD_MS);
        expect((yield* promise(() => answer)).status, host.output()).toBe(200);
        const spent = yield* promise(() => host.call("POST", "/checks?count=70"));
        expect(spent.status, host.output()).toBe(200);
        const letGo = yield* letGoWithin(host, 0, 15_000);
        expect(letGo.errorMessage).toContain("No stored work was in flight in it.");
        expect(letGo.startedAt).toBeLessThan(at - AHEAD_MS + PAUSE_MS);
        yield* promise(() => host.untilPast(at + 3_000));
        const records = yield* promise(() => host.records());
        expect(
          startsAfter(records, letGo.startedAt),
          records.map((row) => `${row.name}:${row.errorTag}`).join(", "),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "late-wake-from-an-idle-copy-is-dropped": property(
    {},
    () =>
      Effect.gen(function* () {
        const AHEAD_MS = 10_000;
        const PAUSE_MS = 6_000;
        const host = yield* copyHost({
          copySubrequests: limits,
          setWakePause: { beyondMs: PAUSE_MS, pauseMs: PAUSE_MS },
          idleMs: 1_000,
        });
        const { at, answer } = host.wakeAhead(AHEAD_MS);
        expect((yield* promise(() => answer)).status, host.output()).toBe(200);
        const idle = yield* promise(() =>
          host.until(
            (records) => records.find((row) => row.name === "let go" && row.errorTag === "Idle"),
            PAUSE_MS,
          ),
        );
        expect(idle, host.output()).toBeDefined();
        expect(idle!.startedAt).toBeLessThan(at - AHEAD_MS + PAUSE_MS);
        yield* promise(() => host.untilPast(at + 3_000));
        const records = yield* promise(() => host.records());
        expect(
          startsAfter(records, idle!.startedAt),
          records.map((row) => `${row.name}:${row.errorTag}:${row.startedAt - at}`).join(", "),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
