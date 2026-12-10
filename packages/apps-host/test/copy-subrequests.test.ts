import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  copyHost,
  copyOf,
  type CopyHost,
  HARD,
  hitsOf,
  letGos,
  limits,
  QUIET,
  spentBy,
  startsAfter,
  WAIT_MS,
} from "../testing/copy-host.ts";
import declarations from "./copy-subrequests.verifies.ts";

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
  "spent-copy-is-replaced-and-its-work-resumes": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const first = yield* start(host, "fetch");
        const letGo = yield* letGoWithin(host, 0, 20_000);
        expect(spentBy(letGo), letGo.errorMessage ?? "").toBeGreaterThanOrEqual(HARD);
        expect(letGo.errorMessage).toContain("No call was open in it.");
        expect(letGo.errorMessage).toContain("Stored work was in flight in it");
        expect(letGo.errorMessage).toContain("A new copy starts now");
        const resumed = yield* promise(() =>
          host.until((records) => {
            const started = startsAfter(records, letGo.startedAt)[0];
            const wake = records.find(
              (row) => row.kind === "wake" && row.startedAt >= letGo.startedAt,
            );
            return started !== undefined && wake !== undefined ? { started, wake } : undefined;
          }, 20_000),
        );
        expect(resumed, host.output()).toBeDefined();
        expect(resumed!.started.errorTag).toBe("AfterSubrequests");
        expect(resumed!.wake.via).toBe("alarm");
        const writes = yield* promise(() =>
          host.hitsUntil((hits) => {
            const written = hitsOf(hits, "/write");
            return written.length >= 2 ? written : undefined;
          }, 20_000),
        );
        expect(writes, host.output()).toBeDefined();
        expect(writes!.map((hit) => hit.request)).toEqual(["req_1", "req_1"]);
        expect(writes![0]!.copy).toBe(first);
        expect(writes![1]!.copy).not.toBe(first);
        expect(writes![1]!.at).toBeGreaterThan(letGo.startedAt);
        const second = yield* promise(() =>
          host.hitsUntil(
            (hits) => hitsOf(hits, "/spent").find((hit) => hit.copy === writes![1]!.copy),
            20_000,
          ),
        );
        expect(second?.n, host.output()).toBe(1);
        expect(hitsOf(host.hits(), "/spent", first).length).toBeLessThan(HARD);
        expect(
          (yield* promise(() => host.records())).filter(
            (row) => row.kind === "request" && row.startedAt > letGo.startedAt,
          ),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "quiet-copy-is-let-go-at-the-quiet-allowance": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const answers = yield* Effect.forEach(
          Array.from({ length: 7 }),
          () => promise(() => host.call("POST", "/checks?count=10")),
          { concurrency: 1 },
        );
        expect(
          answers.map((answer) => answer.status),
          host.output(),
        ).toEqual(Array.from({ length: 7 }, () => 200));
        const letGo = yield* letGoWithin(host, 0, 20_000);
        expect(spentBy(letGo), letGo.errorMessage ?? "").toBeGreaterThanOrEqual(QUIET);
        expect(spentBy(letGo)).toBeLessThan(HARD);
        expect(letGo.errorMessage).toContain("No call was open in it.");
        expect(letGo.errorMessage).toContain("No stored work was in flight in it.");
        expect(letGo.errorMessage).toContain("A new copy starts on the app's next call.");
        expect(host.hits()).toEqual([]);
        const answer = yield* promise(() => host.call("POST", "/checks?count=1"));
        expect(answer.status, host.output()).toBe(200);
        const started = yield* promise(() =>
          host.until((records) => startsAfter(records, letGo.startedAt)[0], 10_000),
        );
        expect(started?.errorTag, host.output()).toBe("AfterSubrequests");
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "open-call-is-cut-off-past-the-hard-allowance": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const waiting = host.call("GET", "/wait");
        yield* start(host, "fetch");
        const answer = yield* promise(() => waiting);
        expect(answer.status, host.output()).toBe(503);
        const records = yield* promise(() => host.records());
        const letGo = letGos(records)[0];
        expect(letGo, host.output()).toBeDefined();
        expect(spentBy(letGo!)).toBeGreaterThanOrEqual(HARD);
        expect(letGo!.errorMessage).toContain("1 call was still open and cut off");
        const wait = records.find((row) => row.kind === "request" && row.name === "GET /wait");
        expect(wait?.outcome).toBe("cut_off");
        expect(wait?.errorMessage).toContain(
          "The app's copy had made most of the outbound requests the platform allows one copy",
        );
        expect(wait!.durationMs).toBeLessThan(WAIT_MS / 2);
        expect(letGo!.startedAt).toBeLessThan(wait!.startedAt + WAIT_MS / 2);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "let-go-leaves-unhanded-events-for-the-next-copy": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* copyHost({ copySubrequests: limits });
        const waiting = host.call("GET", "/wait");
        const emitted = yield* promise(() => host.call("POST", "/emit?count=2"));
        expect(emitted.status, host.output()).toBe(200);
        const first = copyOf(emitted.body);
        yield* start(host, "fetch");
        const answer = yield* promise(() => waiting);
        expect(answer.status, host.output()).toBe(503);
        const letGo = yield* letGoWithin(host, 0, 20_000);
        expect(letGo.errorMessage).toContain(
          "2 of its events were not handed over yet; they stay in the app's outbox",
        );
        const handed = yield* promise(() =>
          host.hitsUntil(() => (host.recorded().length >= 2 ? host.recorded() : undefined), 20_000),
        );
        expect(handed, host.output()).toBeDefined();
        expect(handed!.map((event) => event.id).sort()).toEqual([`${first}-1`, `${first}-2`]);
        const started = yield* promise(() =>
          host.until((records) => startsAfter(records, letGo.startedAt)[0], 10_000),
        );
        expect(started?.errorTag, host.output()).toBe("AfterSubrequests");
        for (const event of handed!) expect(event.at).toBeGreaterThanOrEqual(started!.startedAt);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
