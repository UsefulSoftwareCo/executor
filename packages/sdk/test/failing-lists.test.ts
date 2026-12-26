import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Fiber, Schema } from "effect";
import { failingLists, type Answer, type Reader, type Target } from "../testing/failing-lists.ts";
import declarations from "./failing-lists.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Lasting = Schema.Literals(["service down", "sign-in refused", "app throws"]);
const Search = Schema.Literals(["search", "batched search"]);
const LoadMs = between(50, 950);
const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000] as const;
const rememberedMs = 30_000;
const renewMs = 24 * 60 * 60_000;
const slowFromMs = 1_000;
const searchEveryMs = 5_000;
const loadsAtOnce = 2;
const times = (count: number) => Array.from({ length: count }, (_, index) => index);
const each = <const K extends string, V>(keys: ReadonlyArray<K>, value: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;

const denied = [
  "scope missing",
  "access denied",
  "MCP server denies access",
  "app reports denied access",
] as const satisfies ReadonlyArray<Answer>;
const limited = [
  "service limits requests",
  "service states a limit",
  "MCP server limits requests",
  "skill source limits requests",
] as const satisfies ReadonlyArray<Answer>;
const passingWhenSlow = ["API is changing", "storage fails", "accounts fail"] as const;
const passing = [...limited, "app data fails", ...passingWhenSlow] as const satisfies ReadonlyArray<
  Answer | "accounts fail"
>;
const slowKinds = [...Lasting.literals, ...denied, ...limited, "app data fails"] as const;
const slowCase = (failure: (typeof slowKinds)[number]) => ({
  failure,
  apps: 1,
  loadMs: 3_000,
  speedsUp: false,
  searches: 3,
});
const waiting = ["dashboard", "describe", "call", "MCP tool list"] as const satisfies Reader[];
const targets = {
  "a new version": { deploy: "two" },
  "another account": { account: "own" },
  "a new credential": { credential: 2 },
} as const satisfies Record<string, Target>;

tests(declarations, {
  "retries-are-spaced": property(
    {
      answer: Lasting,
      reader: Search,
      loadMs: LoadMs,
      gapMs: between(100, 3_000),
      together: between(1, 5),
    },
    ({ answer, reader, loadMs, gapMs, together }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer, loadMs });
        const first = yield* app.read(reader);
        expect(first).toMatchObject({ waitedMs: loadMs, found: false });
        const longEnough = waits.reduce((sum, wait) => sum + wait + gapMs + 2 * loadMs, 0);
        for (const _ of times(Math.ceil(longEnough / gapMs))) {
          const lastFailed = app.requests.at(-1)!.at + loadMs;
          const live = app.now() - lastFailed >= rememberedMs;
          const started = yield* Effect.forEach(times(together), () => app.start(reader));
          for (const { waitedMs, error } of yield* Effect.forEach(started, app.finish)) {
            expect(error).toEqual(first.error);
            expect(waitedMs).toBe(live ? loadMs : 0);
          }
          yield* app.pass(gapMs);
        }

        expect(app.requests.length).toBeGreaterThanOrEqual(waits.length);
        const spaces = app.requests
          .slice(1, waits.length)
          .map(({ at }, index) => at - (app.requests[index]!.at + loadMs));
        for (const [index, space] of spaces.entries()) {
          expect(space).toBeGreaterThanOrEqual(waits[index]!);
          expect(space).toBeLessThanOrEqual(waits[index]! + gapMs + loadMs);
        }
        expect(app.asking.peak).toBe(1);
      }),
    { runs: 12 },
  ),
  "a-repaired-app-is-found": property(
    { answer: Lasting, loadMs: LoadMs, gapMs: between(500, 40_000), before: between(1, 12) },
    ({ answer, loadMs, gapMs, before }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer, loadMs });
        for (const _ of times(before)) {
          expect((yield* app.read("search")).found).toBe(false);
          yield* app.pass(gapMs);
        }
        app.host.answer = "lists";
        const lastFailed = app.requests.at(-1)!.at + loadMs;
        const failures = app.requests.length;
        const searches = yield* Effect.forEach(times(Math.ceil(rememberedMs / gapMs) + 2), () =>
          Effect.gen(function* () {
            const sinceFailure = app.now() - lastFailed;
            const read = yield* app.read("search");
            yield* app.pass(gapMs);
            return { ...read, sinceFailure };
          }),
        );
        const firstFound = searches.findIndex(({ found }) => found);
        expect(firstFound).toBeGreaterThanOrEqual(0);
        for (const [index, { found, waitedMs, sinceFailure }] of searches.entries()) {
          expect(found).toBe(index >= firstFound);
          if (!found)
            expect({ waitedMs, late: sinceFailure >= rememberedMs }).toEqual({
              waitedMs: 0,
              late: false,
            });
        }
        expect(app.requests).toHaveLength(failures + 1);
      }),
    { runs: 25 },
  ),
  "a-success-replaces-the-failure": property(
    {
      answer: Lasting,
      loadMs: LoadMs,
      failures: between(1, 5),
      by: Schema.Literals(["search", "MCP tool list"]),
    },
    ({ answer, loadMs, failures, by }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer, loadMs });
        yield* app.read("search");
        for (const wait of waits.slice(0, failures - 1)) {
          yield* app.pass(wait);
          expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
          yield* app.pass(loadMs);
        }
        expect(app.requests).toHaveLength(failures);
        app.host.answer = "lists";
        if (by === "search") {
          yield* app.pass(waits[failures - 1]!);
          expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
          yield* app.pass(loadMs);
        } else expect(yield* app.read(by)).toMatchObject({ found: true });

        yield* app.loseRows;
        app.host.answer = answer;
        expect(yield* app.read("search")).toMatchObject({
          found: false,
          waitedMs: loadMs,
        });
        const loads = app.requests.length;
        yield* app.pass(waits[0]);
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
        expect(app.requests).toHaveLength(loads + 1);
      }),
    {
      runs: 10,
      regressions: {
        "background retry": { answer: "service down", loadMs: 500, failures: 3, by: "search" },
        "MCP tool list": { answer: "service down", loadMs: 500, failures: 3, by: "MCP tool list" },
      },
    },
  ),
  "retries-that-never-finish": property(
    {
      loadMs: LoadMs,
      lost: between(1, 4),
      how: Schema.Literals(["refused for a while", "refused for good", "stopped"]),
    },
    ({ loadMs, lost, how }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "service down", loadMs });
        yield* app.read("search");
        yield* app.pass(waits[0]);
        if (how !== "stopped") app.host.background = "refuses work";
        for (const count of times(lost).map((index) => index + 1)) {
          expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
          expect(app.requests).toHaveLength(how === "stopped" ? 1 + count : 1);
          yield* app.pass(loadMs - 1);
          if (how === "stopped") yield* app.stopBackground;
        }
        app.host.answer = "lists";
        if (how === "refused for good") {
          yield* app.pass(rememberedMs);
          return expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: loadMs });
        }
        app.host.background = "takes work";
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
        yield* app.pass(loadMs);
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: 0 });
      }),
    {
      runs: 12,
      regressions: {
        "refused for a while": { loadMs: 500, lost: 2, how: "refused for a while" },
        "refused for good": { loadMs: 500, lost: 2, how: "refused for good" },
        stopped: { loadMs: 500, lost: 3, how: "stopped" },
      },
    },
  ),
  "a-good-list-is-kept": property(
    {
      answer: Schema.Literals([...Lasting.literals, "service limits requests", "storage fails"]),
      loadMs: LoadMs,
      kept: Schema.Literals(["search rows", "memory"]),
      gapMs: between(1_000, 60 * 60_000),
      refreshes: between(1, 6),
    },
    ({ answer, loadMs, kept, gapMs, refreshes }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "lists", loadMs });
        yield* app.read(kept === "memory" ? "dashboard" : "search");
        app.host.answer = answer;
        for (const _ of times(refreshes)) {
          yield* app.pass(gapMs);
          if (kept === "memory") {
            yield* app.read("dashboard");
            yield* app.pass(loadMs);
            yield* app.loseRows;
          }
          expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: 0 });
        }
      }),
    {
      runs: 20,
      regressions: {
        "failed refresh": {
          answer: "service down",
          loadMs: 500,
          kept: "memory",
          gapMs: 40_000,
          refreshes: 2,
        },
        "failed renewal": {
          answer: "service down",
          loadMs: 500,
          kept: "search rows",
          gapMs: 60 * 60_000,
          refreshes: 6,
        },
      },
    },
  ),
  "passing-failures-are-not-remembered": property(
    { failure: Schema.Literals(passing), loadMs: LoadMs, extraMs: Schema.Literals([0, 2_000]) },
    ({ failure, loadMs, extraMs }) =>
      Effect.gen(function* () {
        const took = passingWhenSlow.some((each) => each === failure) ? loadMs + extraMs : loadMs;
        const waitedMs = failure === "accounts fail" ? 0 : took;
        const failing = (app: {
          readonly host: { answer: Answer; accounts: "resolve" | "fail" };
        }) => {
          if (failure === "accounts fail") app.host.accounts = "fail";
          else app.host.answer = failure;
        };
        const app = yield* failingLists({ answer: "service down", loadMs: took });
        failing(app);
        for (const _ of times(3))
          expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs });
        app.host.accounts = "resolve";
        app.host.answer = "lists";
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: took });

        const known = yield* failingLists({ answer: "service down", loadMs });
        const older = yield* known.read("search");
        failing(known);
        yield* known.pass(waits[0]);
        for (const count of times(3)) {
          expect(yield* known.read("search")).toEqual({ ...older, waitedMs: 0 });
          if (failure !== "accounts fail") expect(known.requests).toHaveLength(2 + count);
          yield* known.pass(loadMs);
        }
      }),
    {
      runs: 8,
      regressions: each(passing, (failure) => ({ failure, loadMs: 500, extraMs: 2_000 as const })),
    },
  ),
  "access-granted-at-the-service": property(
    { denial: Schema.Literals(denied), loadMs: LoadMs, searches: between(1, 4) },
    ({ denial, loadMs, searches }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: denial, loadMs });
        for (const count of times(searches)) {
          expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: loadMs });
          expect(app.requests).toHaveLength(count + 1);
        }
        app.host.answer = "lists";
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: loadMs });
      }),
    {
      runs: 6,
      regressions: each(denied, (denial) => ({ denial, loadMs: 500, searches: 1 })),
    },
  ),
  "slow-failures-wait-once": property(
    {
      failure: Schema.Literals(slowKinds),
      apps: between(1, 6),
      loadMs: between(200, 3_000),
      speedsUp: Schema.Boolean,
      searches: between(1, 4),
    },
    ({ failure, apps, loadMs, speedsUp, searches }) =>
      Effect.gen(function* () {
        const service = yield* failingLists({ answer: failure, loadMs });
        const search = Effect.gen(function* () {
          const started = yield* Effect.forEach(times(apps), (app) =>
            service.start("search", { app: `app ${app}` }),
          );
          const read = yield* Effect.forEach(started, service.finish);
          yield* service.pass(searchEveryMs);
          return {
            found: read.every(({ found }) => found),
            waitedMs: Math.max(...read.map(({ waitedMs }) => waitedMs)),
          };
        });
        expect(yield* search).toEqual({
          found: false,
          waitedMs: Math.ceil(apps / loadsAtOnce) * loadMs,
        });
        const laterMs = speedsUp ? Math.min(loadMs, 500) : loadMs;
        service.host.loadMs = laterMs;
        for (const _ of times(searches)) {
          const later = yield* search;
          expect(later.found).toBe(false);
          expect(later.waitedMs).toBeLessThan(slowFromMs);
          if (loadMs >= slowFromMs) expect(later.waitedMs).toBe(0);
        }
        const spaced = Schema.is(Lasting)(failure) && laterMs < slowFromMs;
        if (spaced) return;
        service.host.answer = "lists";
        yield* search;
        yield* service.pass(apps * loadMs);
        expect(yield* search).toEqual({ found: true, waitedMs: 0 });
      }),
    {
      runs: 20,
      regressions: {
        "access denied after 3 s": slowCase("access denied"),
        "a rate limit after 3 s": slowCase("service limits requests"),
        "app data after 3 s": slowCase("app data fails"),
        "service down after 3 s": slowCase("service down"),
        "denied slowly, then at once": { ...slowCase("access denied"), speedsUp: true },
        "six apps in turn": { ...slowCase("access denied"), apps: 6, loadMs: 500 },
        "app data of six apps in turn": { ...slowCase("app data fails"), apps: 6, loadMs: 500 },
      },
    },
  ),
  "denied-renewals-keep-their-notice": property(
    { denial: Schema.Literals(denied), loadMs: LoadMs, laterMs: between(0, 60 * 60_000) },
    ({ denial, loadMs, laterMs }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "lists", loadMs });
        const listed = app.now();
        yield* app.read("search");
        app.host.answer = denial;
        yield* app.pass(renewMs);
        expect(yield* app.read("search")).toMatchObject({ found: true, notice: undefined });
        yield* app.pass(loadMs);
        for (const day of times(6)) {
          for (const _ of times(2)) {
            expect(yield* app.read("search"), `day ${day + 1}`).toMatchObject({
              found: true,
              waitedMs: 0,
              notice: expect.stringMatching(/^App(Provider|Evaluation)Failed$/u),
            });
            yield* app.pass(Math.min(laterMs, 10 * 60_000));
          }
          yield* app.pass(Math.max(0, listed + (day + 2) * renewMs - app.now()));
        }
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: loadMs });
      }),
    {
      runs: 4,
      regressions: each(denied, (denial) => ({ denial, loadMs: 500, laterMs: 0 })),
    },
  ),
  "a-clock-set-back": property(
    {
      answer: Lasting,
      loadMs: LoadMs,
      backMs: between(1_000, 24 * 60 * 60_000),
      failures: between(1, 4),
    },
    ({ answer, loadMs, backMs, failures }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer, loadMs });
        for (const wait of [0, ...waits.slice(0, failures - 1)]) {
          yield* app.pass(wait);
          yield* app.read("search");
          yield* app.pass(loadMs);
        }
        yield* app.setClockBack(backMs + loadMs);
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: loadMs });
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
        yield* app.setClockBack(backMs);
        app.host.answer = "lists";
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: loadMs });
      }),
    {
      runs: 12,
      regressions: {
        "a second": { answer: "service down", loadMs: 500, backMs: 1_000, failures: 1 },
      },
    },
  ),
  "stopped-loads": property(
    {
      stoppedAfterMs: Schema.Literals([200, 999, 1_000, 5_000]),
      by: Schema.Literals(["host", "limit"]),
    },
    ({ stoppedAfterMs, by }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "never answers", loadMs: 0 });
        const leaver = yield* app.start("search");
        const ranFor = by === "host" ? stoppedAfterMs : 45_000;
        if (by === "limit") {
          yield* app.pass(10_000);
          yield* Fiber.interrupt(leaver);
          expect((yield* app.read("search")).error).toMatchObject({
            _tag: "ToolListingTimedOut",
            running: true,
          });
          yield* app.pass(ranFor - 10_000);
        } else {
          yield* app.pass(ranFor);
          yield* app.stopBackground;
          yield* app.finish(leaver);
        }
        app.host.answer = "lists";
        app.host.loadMs = 300;
        expect(yield* app.read("search")).toMatchObject({
          waitedMs: 0,
          error: { _tag: "ToolListingTimedOut", running: false, elapsedMs: ranFor },
        });
        yield* app.pass(300);
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: 0 });
      }),
    {
      runs: 4,
      regressions: {
        limit: { stoppedAfterMs: 5_000, by: "limit" },
        ...each(["200", "999", "1000", "5000"], (ms) => ({
          stoppedAfterMs: Number(ms) as 200 | 999 | 1_000 | 5_000,
          by: "host" as const,
        })),
      },
    },
  ),
  "other-readers-wait": property(
    { reader: Schema.Literals(waiting), answer: Lasting, loadMs: LoadMs },
    ({ reader, answer, loadMs }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer, loadMs });
        const { error } = yield* app.read("search");
        for (const loads of [2, 3]) {
          expect(yield* app.read(reader)).toMatchObject({ found: false, error, waitedMs: loadMs });
          expect(app.requests).toHaveLength(loads);
        }
        expect(yield* app.read("search")).toMatchObject({ found: false, waitedMs: 0 });
        app.host.answer = "lists";
        expect(yield* app.read(reader)).toMatchObject({ found: true, waitedMs: loadMs });
        expect(yield* app.read("search")).toMatchObject({ found: true, waitedMs: 0 });
        expect(app.requests).toHaveLength(4);
      }),
    {
      runs: 6,
      regressions: each(waiting, (reader) => ({
        reader,
        answer: "service down" as const,
        loadMs: 500,
      })),
    },
  ),
  "a-new-target-is-loaded": property(
    {
      change: Schema.Literals([
        "a new version",
        "another account",
        "a new credential",
        "a refresh",
      ]),
      reader: Search,
      loadMs: LoadMs,
    },
    ({ change, reader, loadMs }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "service down", loadMs });
        yield* app.read(reader);
        expect(yield* app.read(reader)).toMatchObject({ found: false, waitedMs: 0 });
        app.host.answer = "lists";
        if (change === "a refresh") yield* app.changed();
        else {
          expect(yield* app.read(reader, targets[change])).toMatchObject({
            found: true,
            waitedMs: loadMs,
          });
          return expect(yield* app.read(reader)).toMatchObject({ found: false, waitedMs: 0 });
        }
        yield* app.pass(1);
        expect(yield* app.read(reader)).toMatchObject({ found: true, waitedMs: loadMs });
      }),
    {
      runs: 8,
      regressions: each(
        ["a new version", "another account", "a new credential", "a refresh"],
        (change) => ({ change, reader: "search" as const, loadMs: 500 }),
      ),
    },
  ),
  "access-comes-first": property(
    { reader: Search, loadMs: LoadMs, laterMs: Schema.Literals([0, 1_500]) },
    ({ reader, loadMs, laterMs }) =>
      Effect.gen(function* () {
        const app = yield* failingLists({ answer: "service down", loadMs });
        const { error } = yield* app.read(reader);
        yield* app.pass(laterMs);
        app.host.mayUse = false;
        const refused = yield* app.read(reader);
        expect(refused.error).toMatchObject({ _tag: "StorageError" });
        expect(app.requests).toHaveLength(1);
        app.host.mayUse = true;
        expect(yield* app.read(reader)).toMatchObject({ found: false, error, waitedMs: 0 });
      }),
    {
      runs: 6,
      regressions: {
        batched: { reader: "batched search", loadMs: 500, laterMs: 1_500 },
        alone: { reader: "search", loadMs: 500, laterMs: 1_500 },
      },
    },
  ),
});
