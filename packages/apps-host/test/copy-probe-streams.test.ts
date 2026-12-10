import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  copyHost,
  type CopyHost,
  hitsOf,
  letGos,
  limits,
  named,
  PLATFORM,
} from "../testing/copy-host.ts";
import declarations from "./copy-probe-streams.verifies.ts";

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
  "short-call-swallowing-a-refusal-replaces-the-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const quietMs = 3_000;
        const host = yield* copyHost({
          copySubrequests: { ...limits, probeEveryMs: quietMs },
          platformSubrequests: PLATFORM,
        });
        const { first, refused: refusedCall } = yield* promise(() =>
          host.swallowUntilRefused(PLATFORM * 2),
        );
        expect(first.sent).toBe(true);
        expect(refusedCall?.sent, host.output()).toBe(false);
        expect(refusedCall?.copy).toBe(first.copy);
        const refused = yield* promise(() => host.swallowAfterQuiet(quietMs, 3));
        expect(refused, host.output()).toBeDefined();
        const letGo = yield* letGoWithin(host, 0, 15_000);
        expect(letGo.errorMessage).toContain(
          "a challenge the app host had the copy send never arrived",
        );
        const after = yield* promise(() => host.swallow());
        expect(after.sent, host.output()).toBe(true);
        expect(after.copy).not.toBe(first.copy);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "cut-off-call-gets-a-retryable-budget-stop": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const waiting = host.fetched("GET", "/wait");
        const streaming = host.fetched("GET", "/stream");
        yield* start(host, "fetch");
        const before = yield* promise(() => waiting);
        expect(before.stop?.tag, host.output()).toBe("SubrequestBudget");
        expect(before.stop?.retryable).toBe(true);
        const after = yield* promise(() => streaming);
        expect(after.status, host.output()).toBe(200);
        expect(after.first).toMatch(/^[0-9a-f]{8}\n$/u);
        expect(after.bodyStop?.tag, host.output()).toBe("SubrequestBudget");
        expect(after.bodyStop?.retryable).toBe(true);
        const records = yield* promise(() => host.records());
        const rowOf = (name: string) =>
          records.find((row) => row.kind === "request" && row.name === name);
        expect(rowOf("GET /wait")?.outcome, host.output()).toBe("cut_off");
        expect(rowOf("GET /stream")?.errorMessage, host.output()).toContain(
          "copy had made most of the outbound requests",
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "silent-open-stream-on-a-refused-copy-is-replaced": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({
          copySubrequests: { ...limits, probeEveryMs: 2_000 },
          platformSubrequests: PLATFORM,
        });
        const held = yield* promise(() =>
          host.fetched(
            "GET",
            `/hold?spend=${PLATFORM * 2}&ms=60000&to=${encodeURIComponent(host.receiver)}`,
          ),
        );
        expect(held.status, host.output()).toBe(200);
        expect(held.bodyStop?.tag, host.output()).toBe("SubrequestBudget");
        const records = yield* promise(() => host.records());
        const refused = named(records, "outbound refused")[0];
        expect(refused?.errorMessage, host.output()).toContain("while calls were open in it");
        const letGo = letGos(records)[0];
        expect(letGo?.errorMessage, host.output()).toContain(
          "a challenge the app host had the copy send never arrived",
        );
        expect(hitsOf(host.hits(), "/held").length).toBeLessThan(PLATFORM * 2);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "silent-open-stream-on-a-healthy-copy-is-kept": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: { ...limits, probeEveryMs: 1_000 } });
        const held = yield* promise(() =>
          host.fetched("GET", `/hold?spend=0&ms=9000&to=${encodeURIComponent(host.receiver)}`),
        );
        expect(held.status, host.output()).toBe(200);
        expect(held.bodyStop, host.output()).toBeUndefined();
        const records = yield* promise(() => host.records());
        const probes = named(records, "outbound probe").filter((row) =>
          (row.errorMessage ?? "").includes("while calls were open in it"),
        );
        expect(
          probes.map((row) => row.outcome),
          host.output(),
        ).toEqual(probes.map(() => "ok"));
        expect(probes.length).toBeGreaterThanOrEqual(2);
        expect(probes.length).toBeLessThanOrEqual(4);
        const gaps = probes.slice(1).map((row, index) => row.startedAt - probes[index]!.startedAt);
        expect(gaps.every((gap, index) => index === 0 || gap > gaps[index - 1]!)).toBe(true);
        expect(named(records, "outbound refused")).toEqual([]);
        expect(letGos(records)).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
