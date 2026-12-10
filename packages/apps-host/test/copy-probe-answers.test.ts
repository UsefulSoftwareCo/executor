import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { copyHost, type CopyHost, letGos, limits, named, PLATFORM } from "../testing/copy-host.ts";
import declarations from "./copy-probe-answers.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const letGoWithin = (host: CopyHost, index: number, withinMs: number) =>
  Effect.gen(function* () {
    const letGo = yield* promise(() => host.until((records) => letGos(records)[index], withinMs));
    expect(letGo, host.output()).toBeDefined();
    return letGo!;
  });

tests(declarations, {
  "unanswered-probe-keeps-the-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: limits,
          platformSubrequests: PLATFORM,
          probeCopy: "unanswered",
        });
        const { first, refused: refusedCall } = yield* promise(() =>
          host.swallowUntilRefused(PLATFORM * 2),
        );
        expect(refusedCall?.sent, host.output()).toBe(false);
        const said = yield* promise(() => host.call("GET", "/refused"));
        expect(said.status, host.output()).toBe(500);
        const probed = yield* promise(() =>
          host.until((records) => named(records, "outbound probe")[0], 15_000),
        );
        expect(probed, host.output()).toBeDefined();
        expect(probed!.outcome).toBe("error");
        expect(probed!.errorMessage).toContain("the probe was inconclusive");
        expect(probed!.errorMessage).toContain("the copy did not answer within");
        const records = yield* promise(() => host.records());
        expect(named(records, "outbound refused")).toEqual([]);
        expect(letGos(records)).toEqual([]);
        const after = yield* promise(() => host.swallow());
        expect(after.copy, host.output()).toBe(first.copy);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "forged-probe-answer-does-not-keep-a-refused-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: limits,
          platformSubrequests: PLATFORM,
          probeCopy: "forged",
        });
        const { first, refused: refusedCall } = yield* promise(() =>
          host.swallowUntilRefused(PLATFORM * 2),
        );
        expect(refusedCall?.sent, host.output()).toBe(false);
        const said = yield* promise(() => host.call("GET", "/refused"));
        expect(said.status, host.output()).toBe(500);
        const refused = yield* promise(() =>
          host.until((records) => named(records, "outbound refused")[0], 15_000),
        );
        expect(refused, host.output()).toBeDefined();
        const records = yield* promise(() => host.records());
        expect(
          named(records, "outbound probe").filter((row) => row.outcome === "ok"),
          host.output(),
        ).toEqual([]);
        yield* letGoWithin(host, 0, 15_000);
        const after = yield* promise(() => host.swallow());
        expect(after.sent, host.output()).toBe(true);
        expect(after.copy).not.toBe(first.copy);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
