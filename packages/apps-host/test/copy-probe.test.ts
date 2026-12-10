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
  QUIET,
  startsAfter,
} from "../testing/copy-host.ts";
import declarations from "./copy-probe.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const start = (host: CopyHost, mode: "fetch" | "files") =>
  Effect.gen(function* () {
    const answer = yield* promise(() =>
      host.call(
        "POST",
        `/start?mode=${mode}&request=req_1&to=${encodeURIComponent(host.receiver)}`,
      ),
    );
    expect(answer.status, host.output()).toBe(200);
    return Schema.decodeUnknownSync(Schema.Struct({ copy: Schema.String }))(JSON.parse(answer.body))
      .copy;
  });

const letGoWithin = (host: CopyHost, index: number, withinMs: number) =>
  Effect.gen(function* () {
    const letGo = yield* promise(() => host.until((records) => letGos(records)[index], withinMs));
    expect(letGo, host.output()).toBeDefined();
    return letGo!;
  });

tests(declarations, {
  "confirmed-platform-refusal-replaces-the-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits, platformSubrequests: PLATFORM });
        const first = yield* start(host, "fetch");
        const refused = yield* promise(() =>
          host.until((records) => named(records, "outbound refused")[0], 60_000),
        );
        expect(refused, host.output()).toBeDefined();
        expect(refused!.errorTag).toBe("SubrequestLimitReached");
        expect(refused!.errorMessage).toContain("without the challenge arriving");
        const counted = Number(/had counted (\d+)/u.exec(refused!.errorMessage ?? "")?.[1]);
        expect(counted).toBeLessThanOrEqual(PLATFORM);
        expect(counted).toBeLessThan(QUIET);
        const letGo = yield* letGoWithin(host, 0, 15_000);
        expect(letGo.errorMessage).toContain(
          "a challenge the app host had the copy send never arrived",
        );
        expect(letGo.errorMessage).toContain("Stored work was in flight in it");
        expect(hitsOf(host.hits(), "/spent", first).length).toBeLessThan(PLATFORM);
        const resumed = yield* promise(() =>
          host.hitsUntil(
            (hits) => hitsOf(hits, "/spent").find((hit) => hit.copy !== first),
            20_000,
          ),
        );
        expect(resumed, host.output()).toBeDefined();
        expect(resumed!.at).toBeGreaterThan(letGo.startedAt);
        const started = yield* promise(() =>
          host.until((records) => startsAfter(records, letGo.startedAt)[0], 10_000),
        );
        expect(started?.errorTag, host.output()).toBe("AfterSubrequests");
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "app-saying-too-many-subrequests-keeps-its-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const before = yield* promise(() => host.call("POST", "/checks?count=1"));
        expect(before.status, host.output()).toBe(200);
        const said = yield* promise(() => host.call("GET", "/refused"));
        expect(said.status, host.output()).toBe(500);
        const probed = yield* promise(() =>
          host.until((records) => named(records, "outbound probe")[0], 15_000),
        );
        expect(probed, host.output()).toBeDefined();
        expect(probed!.errorMessage).toContain("the challenge arrived");
        const records = yield* promise(() => host.records());
        expect(named(records, "outbound refused")).toEqual([]);
        expect(letGos(records)).toEqual([]);
        const after = yield* promise(() => host.call("POST", "/checks?count=1"));
        expect(after.status, host.output()).toBe(200);
        expect(copyOf(after.body)).toBe(copyOf(before.body));
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
