import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  copyHost,
  copyOf,
  type CopyHost,
  type Invocation,
  hitsOf,
  letGos,
  limits,
  startsAfter,
} from "../testing/copy-host.ts";
import declarations from "./copy-wakes-kept.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const letGoWithin = (host: CopyHost, index: number, withinMs: number) =>
  Effect.gen(function* () {
    const letGo = yield* promise(() => host.until((records) => letGos(records)[index], withinMs));
    expect(letGo, host.output()).toBeDefined();
    return letGo!;
  });

tests(declarations, {
  "late-far-wake-keeps-the-replacement-wake": property(
    {},
    () =>
      Effect.gen(function* () {
        const LATE_MS = 8_000;
        const LATER_MS = 14_000;
        const host = yield* copyHost({
          copySubrequests: limits,
          setWakeLate: { beyondMs: 60 * 60_000, lateMs: LATE_MS },
        });
        const FAR_MS = 2 * 60 * 60_000;
        const far = host.wakeAhead(FAR_MS);
        expect((yield* promise(() => far.answer)).status, host.output()).toBe(200);
        const spent = yield* promise(() => host.call("POST", "/checks?count=70"));
        expect(spent.status, host.output()).toBe(200);
        yield* letGoWithin(host, 0, LATE_MS / 2);
        const later = yield* promise(() => host.later(LATER_MS));
        expect(later.copy).not.toBe(copyOf(spent.body));
        expect(later.at - LATER_MS).toBeLessThan(far.at - FAR_MS + LATE_MS);
        const hit = yield* promise(() =>
          host.hitsUntil((hits) => hitsOf(hits, "/later")[0], LATER_MS + 15_000),
        );
        expect(hit, host.output()).toBeDefined();
        expect(hit!.copy).toBe(later.copy);
        expect(hit!.at).toBeGreaterThanOrEqual(later.at);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "wake-told-while-the-alarm-reads-the-copy-is-kept": property(
    {},
    () =>
      Effect.gen(function* () {
        const AHEAD_MS = 9_000;
        const HOLD_PAST_START_WRITES_MS = 500;
        const host = yield* copyHost({
          copySubrequests: limits,
          idleMs: 1_000,
          alarmPauseAfterSettleMs: 3_000,
          setWakeLate: { beyondMs: 5_000, lateMs: 1_500 },
        });
        const idleAfter = (from: number) => (records: ReadonlyArray<Invocation>) =>
          records.find(
            (row) => row.name === "let go" && row.errorTag === "Idle" && row.startedAt > from,
          );
        const firstCopyGone = yield* promise(() => host.until(idleAfter(0), 15_000));
        expect(firstCopyGone, host.output()).toBeDefined();
        const { at, answer } = host.wakeAhead(AHEAD_MS, HOLD_PAST_START_WRITES_MS);
        expect((yield* promise(() => answer)).status, host.output()).toBe(200);
        const idle = yield* promise(() =>
          host.until(idleAfter(firstCopyGone!.startedAt), AHEAD_MS - 1_000),
        );
        expect(idle, host.output()).toBeDefined();
        expect(idle!.startedAt).toBeLessThan(at);
        yield* promise(() => host.untilPast(at + 5_000));
        const records = yield* promise(() => host.records());
        const woken = startsAfter(records, idle!.startedAt);
        expect(
          woken.map((row) => row.startedAt >= at - 50),
          records.map((row) => `${row.name}:${row.errorTag}:${row.startedAt - at}`).join(", "),
        ).toEqual([true]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
