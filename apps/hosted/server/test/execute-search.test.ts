import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { executeSearchDatabase, executeSearchHost } from "../testing/execute-search.ts";
import declarations from "./execute-search.verifies.ts";

const Apps = Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 30 }));
const search = { query: "notes", limit: 50 };
const findPath = (index: number) => `tools["notes-${index}"].find`;
const program = `return await tools.search(${JSON.stringify(search)})`;

interface Found {
  readonly items: ReadonlyArray<{ readonly path: string }>;
}
interface Unavailable {
  readonly app: string;
  readonly reason: string;
}

tests(declarations, {
  "reads-its-apps-together": property(
    { apps: Apps },
    ({ apps }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(apps);
        yield* host.call("search", search);
        const bySearch = yield* host.call("search", search);
        const byProgram = yield* host.call("execute", { code: program });

        const found = byProgram.result.structuredContent.execution.value;
        expect(found.items).toHaveLength(apps);
        expect(found.items).toEqual(bySearch.result.structuredContent.items);
        expect(byProgram.statements.toSorted()).toEqual(bySearch.statements.toSorted());
        expect(byProgram.statements.length).toBeLessThan(apps);
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 2 },
  ),
  "a-failed-shared-read-loses-no-app": property(
    { apps: Apps },
    ({ apps }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(apps);
        host.sharedRead.fails = true;
        for (const tools of ["not indexed yet", "indexed"]) {
          const { result } = yield* host.call("execute", { code: program });
          expect(result.structuredContent.execution.value.items, tools).toHaveLength(apps);
        }
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 1 },
  ),
  "an-app-unshared-after-the-read-cannot-be-called": property(
    { unshared: Schema.Literals([0, 1]), shared: Schema.Literals([2, 3]) },
    ({ unshared, shared }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(4);
        yield* host.call("search", search);
        host.sharedRead.afterwards = host.unshare(unshared);
        const { result } = yield* host.call("execute", {
          code: `const { items } = await tools.search(${JSON.stringify(search)});
            const call = (app) => tools[app].find({}).then(() => "ran", () => "refused");
            return {
              found: items.length,
              unshared: await call("notes-${unshared}"),
              shared: await call("notes-${shared}"),
            };`,
        });

        expect(result.structuredContent.execution.value).toEqual({
          found: 4,
          unshared: "refused",
          shared: "ran",
        });
        expect(host.called).toEqual([`app_${shared}`]);
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 2 },
  ),
  "a-failing-app-holds-up-only-the-first-search": property(
    { apps: Schema.Literals([2, 3, 4]) },
    ({ apps }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(apps);
        const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
        host.service.down.add("app_0");
        const said = ({ items }: Found, unavailableApps: ReadonlyArray<Unavailable>) => ({
          found: items.map(({ path }) => path).toSorted(),
          unavailable: unavailableApps.map(({ app, reason }) => {
            const { reference: _, ...said } = JSON.parse(reason);
            return { app, said };
          }),
        });
        const searches = [
          Effect.map(host.call("search", search), ({ result: { structuredContent: answer } }) =>
            said(answer, answer.unavailableApps),
          ),
          Effect.map(host.call("execute", { code: program }), ({ result }) =>
            said(
              result.structuredContent.execution.value,
              result.structuredContent.unavailableApps,
            ),
          ),
        ].map((search) => Effect.provideService(search, Clock.Clock, clock.clock));
        const others = Array.from({ length: apps - 1 }, (_, index) => findPath(index + 1));

        const first = yield* host.whileTheServiceIsSlow(searches[0]!);
        expect(first.asks).toBe(true);
        yield* first.serviceAnswers;
        const answer = yield* first.answer;
        expect(answer).toEqual({
          found: others,
          unavailable: [
            {
              app: "app_0",
              said: expect.objectContaining({
                message: expect.stringContaining("Down for maintenance"),
                retryable: true,
              }),
            },
          ],
        });
        for (const search of searches) {
          const again = yield* host.whileTheServiceIsSlow(search);
          expect(again.asks).toBe(false);
          expect(yield* again.answer).toEqual(answer);
        }
        for (const [name, input] of [
          ["describe", { paths: [findPath(0)] }],
          ["call", { calls: { path: findPath(0), input: {} } }],
        ] as const) {
          const live = yield* host.whileTheServiceIsSlow(
            Effect.provideService(host.call(name, input), Clock.Clock, clock.clock),
          );
          expect(live.asks, name).toBe(true);
          yield* live.serviceAnswers;
          yield* live.answer;
        }

        host.service.down.clear();
        yield* clock.advance("20 seconds");
        const due = yield* host.whileTheServiceIsSlow(searches[0]!);
        expect(yield* due.answer).toEqual(answer);
        yield* due.serviceAnswers;
        yield* host.backgroundEnds;
        for (const search of searches) {
          const repaired = yield* host.whileTheServiceIsSlow(search);
          expect(repaired.asks).toBe(false);
          expect(yield* repaired.answer).toEqual({
            found: [findPath(0), ...others],
            unavailable: [],
          });
        }
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 1 },
  ),
  "a-new-sign-in-is-searched-at-once": property(
    { times: Schema.Literals([1, 2]) },
    ({ times }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(2);
        const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
        const needsAccount = "app_1";
        host.service.watched = needsAccount;
        const searched = Effect.gen(function* () {
          const running = yield* host.whileTheServiceIsSlow(
            Effect.provideService(host.call("search", search), Clock.Clock, clock.clock),
          );
          yield* running.serviceAnswers;
          const { items, unavailableApps } = (yield* running.answer).result.structuredContent;
          return {
            asks: running.asks,
            found: items.map(({ path }: Found["items"][number]) => path).includes(findPath(1)),
            unavailable: unavailableApps.map(({ app }: Unavailable) => app),
          };
        });

        host.service.refusesSignIn.add(needsAccount);
        for (const _ of Array.from({ length: times })) {
          const refused = { found: false, unavailable: [needsAccount] };
          expect(yield* searched).toEqual({ asks: true, ...refused });
          expect(yield* searched).toEqual({ asks: false, ...refused });
          yield* host.signInAgain;
        }
        host.service.refusesSignIn.clear();
        expect(yield* searched).toEqual({ asks: true, found: true, unavailable: [] });
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 1 },
  ),
  "answers-say-which-tools-only-read": property(
    {
      kind: Schema.Literals(["confirmed read", "claimed read", "confirmed write", "not said"]),
    },
    ({ kind }) =>
      Effect.gen(function* () {
        const listed = {
          "confirmed read": { readOnly: true, kindConfirmed: true },
          "claimed read": { readOnly: true },
          "confirmed write": { kindConfirmed: true },
          "not said": {},
        }[kind];
        const host = yield* executeSearchHost(1, [], listed);
        const path = findPath(0);
        const bySearch = yield* host.call("search", search);
        const byProgram = yield* host.call("execute", { code: program });
        const described = yield* host.call("describe", { paths: [path] });

        for (const [answer, items] of [
          ["search", bySearch.result.structuredContent.items],
          ["program", byProgram.result.structuredContent.execution.value.items],
          ["describe", described.result.structuredContent.items],
        ] as const) {
          expect(items, answer).toHaveLength(1);
          const { path: found, readOnly, kindConfirmed } = items[0];
          expect({ found, readOnly, kindConfirmed }, answer).toEqual({ found: path, ...listed });
        }
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 4 },
  ),
});
