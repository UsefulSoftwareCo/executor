import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { copyHost, type CopyHost, hitsOf, limits, named } from "../testing/copy-host.ts";
import declarations from "./copy-hooks-inconclusive.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const askedAtLeast = (host: CopyHost, count: number, withinMs: number) =>
  promise(() =>
    host.hitsUntil(() => (host.asked().length >= count ? host.asked() : undefined), withinMs),
  );

tests(declarations, {
  "inconclusive-probe-unlink-not-run-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: limits,
          probeCopy: "unanswered",
          unlinkPlans: [{ checks: 2, fail: true }, { checks: 2 }],
        });
        yield* promise(() => host.ring());
        const asked = yield* askedAtLeast(host, 2, 30_000);
        expect(asked, host.output()).toEqual([
          "start evt_unlink_1",
          "result evt_unlink_1 HookFailed",
        ]);
        const records = yield* promise(() => host.records());
        const probed = named(records, "outbound probe")[0];
        expect(probed?.errorMessage, host.output()).toContain("the probe was inconclusive");
        const hooks = records.filter((row) => row.kind === "hook");
        expect(hooks.map((row) => row.errorTag)).toEqual(["Error"]);
        expect(hooks[0]!.errorMessage).toContain(
          "could not confirm whether the platform had refused its copy's requests",
        );
        yield* promise(() => host.pause(3_000));
        expect(host.asked()).toHaveLength(2);
        expect(hitsOf(host.hits(), "/hook").filter((hit) => hit.phase === "entered")).toHaveLength(
          1,
        );
        expect(named(records, "outbound refused")).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "unlink-in-probe-cooldown-not-probed-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: { ...limits, probeEveryMs: 60_000 },
          unlinkPlans: [{ checks: 2, fail: true }, { checks: 2 }],
        });
        const said = yield* promise(() => host.call("GET", "/refused"));
        expect(said.status, host.output()).toBe(500);
        const probed = yield* promise(() =>
          host.until((records) => named(records, "outbound probe")[0], 15_000),
        );
        expect(probed?.outcome, host.output()).toBe("ok");
        yield* promise(() => host.ring());
        const asked = yield* askedAtLeast(host, 2, 30_000);
        expect(asked, host.output()).toEqual([
          "start evt_unlink_1",
          "result evt_unlink_1 HookFailed",
        ]);
        yield* promise(() => host.pause(1_000));
        const records = yield* promise(() => host.records());
        expect(named(records, "outbound probe"), host.output()).toHaveLength(1);
        const hooks = records.filter((row) => row.kind === "hook");
        expect(hooks).toHaveLength(1);
        expect(hooks[0]!.errorMessage).toContain(
          "could not confirm whether the platform had refused its copy's requests",
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
