import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  copyHost,
  copyOf,
  type CopyHost,
  hitsOf,
  letGos,
  limits,
  named,
  PLATFORM,
  spentBy,
  startsAfter,
} from "../testing/copy-host.ts";
import declarations from "./copy-hooks.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const letGoWithin = (host: CopyHost, index: number, withinMs: number) =>
  Effect.gen(function* () {
    const letGo = yield* promise(() => host.until((records) => letGos(records)[index], withinMs));
    expect(letGo, host.output()).toBeDefined();
    return letGo!;
  });

const askedAtLeast = (host: CopyHost, count: number, withinMs: number) =>
  promise(() =>
    host.hitsUntil(() => (host.asked().length >= count ? host.asked() : undefined), withinMs),
  );

const unlinkRuns = (host: CopyHost) =>
  Effect.map(
    promise(() => host.call("GET", "/unlinked")),
    (unlinked) =>
      Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ event: Schema.String, checked: Schema.Number })),
      )(JSON.parse(unlinked.body)),
  );

tests(declarations, {
  "hook-cut-off-at-the-hard-allowance-runs-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: { ...limits, letGoAt: 60 },
          unlinkPlans: [{ checks: 600 }, { checks: 10 }],
        });
        yield* promise(() => host.ring());
        const asked = yield* promise(() =>
          host.hitsUntil(() => (host.asked().length >= 4 ? host.asked() : undefined), 45_000),
        );
        expect(asked, host.output()).toEqual([
          "start evt_unlink_1",
          "result evt_unlink_1 SubrequestBudget",
          "start evt_unlink_1",
          "result evt_unlink_1 ok",
        ]);
        const records = yield* promise(() => host.records());
        const hooks = records.filter((row) => row.kind === "hook");
        expect(hooks.map((row) => [row.outcome, row.errorTag])).toEqual([
          ["crashed", "SubrequestBudget"],
          ["ok", null],
        ]);
        expect(hooks[0]!.errorMessage).toContain("The hook was cut off");
        const letGo = letGos(records)[0];
        expect(letGo, host.output()).toBeDefined();
        expect(letGo!.errorMessage).toContain("A hook was still running and was cut off");
        expect(letGo!.startedAt).toBeGreaterThan(hooks[0]!.startedAt);
        expect(letGo!.startedAt).toBeLessThanOrEqual(hooks[1]!.startedAt);
        expect(startsAfter(records, letGo!.startedAt)[0]?.errorTag).toBe("AfterSubrequests");
        const entered = hitsOf(host.hits(), "/hook").filter((hit) => hit.phase === "entered");
        expect(entered.length).toBe(2);
        const unlinked = yield* promise(() => host.call("GET", "/unlinked"));
        const runs = Schema.decodeUnknownSync(
          Schema.Array(Schema.Struct({ event: Schema.String, checked: Schema.Number })),
        )(JSON.parse(unlinked.body));
        expect(runs).toEqual([{ event: "evt_unlink_1", checked: 10 }]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "hook-failing-for-its-own-reason-is-not-run-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: limits,
          unlinkPlans: [{ checks: 2, fail: true }, { checks: 2 }],
        });
        const before = yield* promise(() => host.call("POST", "/checks?count=1"));
        yield* promise(() => host.ring());
        const probed = yield* promise(() =>
          host.until((records) => named(records, "outbound probe")[0], 30_000),
        );
        expect(probed, host.output()).toBeDefined();
        expect(probed!.errorMessage).toContain("the unlinking hook failed");
        const records = yield* promise(() => host.records());
        expect(host.asked()).toEqual(["start evt_unlink_1", "result evt_unlink_1 HookFailed"]);
        expect(
          records.filter((row) => row.kind === "hook").map((row) => [row.outcome, row.errorTag]),
        ).toEqual([["error", "Error"]]);
        expect(hitsOf(host.hits(), "/hook").map((hit) => hit.phase)).toEqual(["entered", "done"]);
        expect(named(records, "outbound refused")).toEqual([]);
        expect(letGos(records)).toEqual([]);
        const after = yield* promise(() => host.call("POST", "/checks?count=1"));
        expect(copyOf(after.body)).toBe(copyOf(before.body));
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "unlink-failing-in-a-refused-copy-runs-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: { ...limits, probeEveryMs: 60_000 },
          platformSubrequests: PLATFORM,
          unlinkPlans: [{ checks: PLATFORM * 2 }, { checks: 2 }],
        });
        yield* promise(() => host.ring());
        const asked = yield* promise(() =>
          host.hitsUntil(() => (host.asked().length >= 4 ? host.asked() : undefined), 45_000),
        );
        expect(asked, host.output()).toEqual([
          "start evt_unlink_1",
          "result evt_unlink_1 SubrequestBudget",
          "start evt_unlink_1",
          "result evt_unlink_1 ok",
        ]);
        const records = yield* promise(() => host.records());
        const hooks = records.filter((row) => row.kind === "hook");
        expect(hooks.map((row) => row.errorTag)).toEqual(["SubrequestBudget", null]);
        expect(hooks[0]!.errorMessage).toContain(
          "a challenge the app host had the copy send never reached it",
        );
        const refused = named(records, "outbound refused")[0];
        expect(refused?.errorMessage, host.output()).toContain("the unlinking hook failed");
        const letGo = letGos(records)[0];
        expect(letGo, host.output()).toBeDefined();
        expect(letGo!.startedAt).toBeLessThanOrEqual(hooks[1]!.startedAt);
        const unlinked = yield* promise(() => host.call("GET", "/unlinked"));
        const runs = Schema.decodeUnknownSync(
          Schema.Array(Schema.Struct({ event: Schema.String, checked: Schema.Number })),
        )(JSON.parse(unlinked.body));
        expect(runs).toEqual([{ event: "evt_unlink_1", checked: 2 }]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "hard-allowance-cuts-off-a-held-restart-hook": property(
    {},
    () =>
      Effect.gen(function* () {
        const HARD = 60;
        const host = yield* copyHost({
          copySubrequests: { ...limits, letGoAt: HARD },
          unlinkPlans: [{ checks: 600, waitMs: 3_000 }, { checks: 2 }],
        });
        yield* promise(() => host.ring());
        const entered = yield* promise(() =>
          host.hitsUntil(
            (hits) => hitsOf(hits, "/hook").find((hit) => hit.phase === "entered"),
            20_000,
          ),
        );
        expect(entered, host.output()).toBeDefined();
        const restarted = host.restart();
        const letGo = yield* letGoWithin(host, 0, 30_000);
        expect(letGo.errorMessage).toContain(
          "A deploy, a settings change or a removal held the app",
        );
        expect(letGo.errorMessage).toContain("A hook was still running and was cut off");
        expect(spentBy(letGo), letGo.errorMessage ?? "").toBeLessThan(HARD * 5);
        yield* promise(() => restarted);
        const asked = yield* askedAtLeast(host, 4, 45_000);
        expect(asked, host.output()).toEqual([
          "start evt_unlink_1",
          "result evt_unlink_1 SubrequestBudget",
          "start evt_unlink_1",
          "result evt_unlink_1 ok",
        ]);
        const records = yield* promise(() => host.records());
        const hooks = records.filter((row) => row.kind === "hook");
        expect(hooks.map((row) => row.errorTag)).toEqual(["SubrequestBudget", null]);
        expect(hooks[0]!.errorMessage).toContain("The hook was cut off");
        expect(hitsOf(host.hits(), "/hook").filter((hit) => hit.phase === "done").length).toBe(1);
        expect(yield* unlinkRuns(host)).toEqual([{ event: "evt_unlink_1", checked: 2 }]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
