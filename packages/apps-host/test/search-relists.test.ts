import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { relistTurnLimits } from "../src/node/relist-turns.ts";
import { staleApps, withStaleApps } from "../testing/search-relists.ts";
import declarations from "./search-relists.verifies.ts";

const { turnMs, quietMs, longestWaitMs } = relistTurnLimits;

const App = Schema.Literals([0, 1, 2, 3, 4]);
const Step = Schema.Union([
  Schema.Struct({ step: Schema.Literals(["search", "connect", "make stale"]) }),
  Schema.Struct({ step: Schema.Literals(["call", "describe", "cut call"]), app: App }),
  Schema.Struct({ step: Schema.Literals(["deploy", "remove"]), app: App }),
  Schema.Struct({
    step: Schema.Literals(["pass", "pass"]),
    millis: Schema.Literals([500, quietMs, longestWaitMs, 3 * longestWaitMs]),
  }),
]);

tests(declarations, {
  "a-call-after-a-search-goes-first": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          const called = stale.apps[5]!;
          yield* stale.search;
          expect(yield* stale.call(called)).toEqual({ status: "completed", value: "hello Ada" });
          yield* stale.untilListed(1);
          expect(stale.started()).toEqual([called]);
          yield* stale.pass(quietMs);
          yield* stale.untilListed(stale.apps.length);
          expect(stale.started().toSorted()).toEqual(stale.apps);
        }),
      ),
    { runs: 1 },
  ),
  "a-call-after-connecting-goes-first": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          const called = stale.apps[5]!;
          yield* stale.connect;
          expect(yield* stale.call(called)).toEqual({ status: "completed", value: "hello Ada" });
          yield* stale.untilListed(1);
          expect(stale.started()).toEqual([called]);
          yield* stale.pass(quietMs);
          yield* stale.untilListed(stale.apps.length);
          expect(stale.started().toSorted()).toEqual(stale.apps);
          expect(stale.mostAtOnce()).toBe(1);
        }),
      ),
    { runs: 1 },
  ),
  "connecting-and-searching-queue-each-app-once": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          yield* stale.connect;
          expect(stale.queued()).toBe(stale.apps.length);
          yield* stale.search;
          expect(stale.queued()).toBe(stale.apps.length);
          yield* stale.pass(quietMs);
          yield* stale.untilListed(stale.apps.length);
          expect(stale.started().toSorted()).toEqual(stale.apps);
        }),
      ),
    { runs: 1 },
  ),
  "ten-searches-list-each-app-once": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          yield* Effect.all(
            Array.from({ length: 10 }, () => stale.search),
            {
              concurrency: "unbounded",
            },
          );
          yield* stale.pass(quietMs);
          yield* stale.untilListed(stale.apps.length);
          expect(stale.started().toSorted()).toEqual(stale.apps);
          expect(stale.mostAtOnce()).toBe(1);
        }),
      ),
    { runs: 1 },
  ),
  "lists-for-each-member-take-turns-too": property(
    {},
    () =>
      withStaleApps(
        6,
        (stale) =>
          Effect.gen(function* () {
            yield* stale.search;
            yield* stale.untilAsleep(quietMs);
            expect(stale.started()).toEqual([]);
            yield* stale.pass(quietMs);
            yield* stale.untilListed(stale.apps.length);
            expect(stale.started().toSorted()).toEqual(stale.apps);
            expect(stale.mostAtOnce()).toBe(1);
          }),
        "for each member",
      ),
    { runs: 1 },
  ),
  "hung-lists-and-calls-hold-the-rest-only-so-long": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          const [hung, next, busy] = stale.apps;
          stale.hangListing(hung!);
          yield* stale.callWithoutEnd(busy!);
          yield* stale.untilListed(1);
          yield* stale.search;
          yield* stale.untilAsleep(quietMs);
          yield* stale.pass(longestWaitMs - 1);
          yield* stale.untilAsleep(longestWaitMs - 2 * quietMs);
          expect(stale.started()).toEqual([busy]);
          yield* stale.pass(1);
          yield* stale.untilStarted(2);
          expect(stale.started()).toEqual([busy, hung]);
          yield* stale.untilAsleep(turnMs);
          yield* stale.pass(turnMs - 1);
          expect(stale.started()).toEqual([busy, hung]);
          yield* stale.pass(1);
          yield* stale.untilListed(2);
          expect(stale.started().slice(0, 3)).toEqual([busy, hung, next]);
        }),
      ),
    { runs: 1 },
  ),
  "a-described-app-is-listed-at-once": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          const described = stale.apps[5]!;
          yield* stale.search;
          expect(yield* stale.describe(described)).toEqual(["greet"]);
          yield* stale.untilListed(1);
          expect(stale.started()).toEqual([described]);
        }),
      ),
    { runs: 1 },
  ),
  "a-page-of-kept-lists-asks-no-app": property(
    {},
    () =>
      Effect.forEach(
        ["for everyone", "for each member"] as const,
        (lists) =>
          withStaleApps(
            1,
            (stale) =>
              Effect.gen(function* () {
                const [app] = stale.apps;
                expect(yield* stale.page(app!)).toEqual(["greet"]);
                yield* stale.untilFinished;
                expect(stale.started()).toEqual([]);
                yield* stale.forgetLists;
                expect(String(yield* Effect.flip(stale.page(app!)))).toContain(
                  "opening a page does not ask the app",
                );
                yield* stale.untilFinished;
                expect(stale.started()).toEqual([]);
              }),
            lists,
          ),
        { concurrency: 2 },
      ),
    { runs: 1 },
  ),
  "replaced-and-removed-apps-leave-the-line": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const lists of ["for everyone", "for each member"] as const)
          yield* withStaleApps(
            6,
            (stale) =>
              Effect.gen(function* () {
                const [, replaced, removed, ...rest] = stale.apps;
                yield* stale.search;
                yield* stale.untilAsleep(quietMs);
                yield* stale.deploy(replaced!);
                yield* stale.remove(removed!);
                const before = stale.started().length;
                yield* stale.pass(quietMs);
                yield* stale.untilStarted(before + 4);
                yield* stale.untilListed(before + 4);
                yield* stale.untilFinished;
                expect(stale.started().slice(before).toSorted(), lists).toEqual([
                  stale.apps[0],
                  ...rest,
                ]);
              }),
            lists,
          );
      }),
    { runs: 1 },
  ),
  "a-restarting-host-loses-no-app": property(
    {},
    () =>
      withStaleApps(6, (stale) =>
        Effect.gen(function* () {
          yield* stale.search;
          stale.hostIs("down");
          yield* stale.passInSteps(quietMs + turnMs);
          expect(stale.started()).toEqual([]);
          stale.hostIs("up");
          yield* stale.finish;
          expect(stale.started().toSorted()).toEqual(stale.apps);
          expect(Object.values(yield* stale.kept).filter(({ fresh }) => fresh)).toHaveLength(6);
        }),
      ),
    { runs: 1 },
  ),
  "whatever-happens-every-app-is-listed": property(
    {
      steps: Schema.Array(Step).check(Schema.isMinLength(3), Schema.isMaxLength(14)),
    },
    ({ steps }, { setup: stale, trace, reached }) =>
      Effect.gen(function* () {
        const deployed = new Map<string, string>();
        const kept = yield* stale.kept;
        for (const app of stale.apps)
          deployed.set(app, kept[app]?.build ?? (yield* stale.deploy(app)));
        yield* stale.makeStale;
        for (const step of [{ step: "search" } as const, ...steps]) {
          const app = stale.apps["app" in step ? step.app : 0]!;
          if (step.step === "search") yield* stale.search;
          else if (step.step === "connect") yield* stale.connect;
          else if (step.step === "make stale") yield* stale.makeStale;
          else if (step.step === "pass") yield* stale.pass(step.millis);
          else if (step.step === "deploy") deployed.set(app, yield* stale.deploy(app));
          else if (!deployed.has(app)) continue;
          else if (step.step === "describe") expect(yield* stale.describe(app)).toEqual(["greet"]);
          else if (step.step === "cut call") yield* stale.cutCall(app, step.app % 2 === 0);
          else if (step.step === "remove") {
            yield* stale.remove(app);
            deployed.delete(app);
          } else
            expect(yield* stale.call(app)).toEqual({ status: "completed", value: "hello Ada" });
          if (stale.unfinished() > 1) reached(`${step.step} while apps wait`);
          trace({ step, unfinished: stale.unfinished() });
        }
        yield* stale.search;
        yield* stale.finish;
        expect(yield* stale.kept).toEqual(
          Object.fromEntries([...deployed].map(([app, build]) => [app, { build, fresh: true }])),
        );
        if (deployed.size === 0) return;
        yield* stale.makeStale;
        const before = stale.started().length;
        yield* stale.search;
        yield* stale.untilAsleep(quietMs);
        yield* stale.pass(quietMs - 1);
        expect(stale.started()).toHaveLength(before);
        yield* stale.pass(1);
        yield* stale.untilStarted(before + deployed.size);
        yield* stale.untilFinished;
        expect(stale.started()).toHaveLength(before + deployed.size);
      }),
    {
      runs: 25,
      setup: staleApps(5),
      mustReach: ["call", "cut call", "deploy", "remove", "connect"].map(
        (step) => `${step} while apps wait`,
      ),
    },
  ),
});
