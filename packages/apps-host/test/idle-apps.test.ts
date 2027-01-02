import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { statelessHostWith, type StatelessHost } from "../testing/stateless-host.ts";
import declarations from "./idle-apps.verifies.ts";

const hostWith = (workers: number, idleSeconds: number) =>
  statelessHostWith(undefined, undefined, undefined, {
    EXECUTOR_APP_WORKERS: String(workers),
    EXECUTOR_APP_WORKER_IDLE_SECONDS: String(idleSeconds),
  });

const loadedApp = async (host: StatelessHost, called?: StatelessHost["call"]) => {
  const call = called ?? (await host.neighbour()).call;
  const copy = async () => {
    const answer = await call("GET", "/loaded");
    expect(answer.status, host.output()).toBe(200);
    return (JSON.parse(answer.text) as { readonly loaded: string }).loaded;
  };
  const first = await copy();
  return { call, stillLoaded: async () => (await copy()) === first };
};

// external: workerd drops an object that nothing holds about 10 s after its last call, so 15 s tells an app that is kept from one that is not.
const PAST_WORKERD_MS = 15_000;

tests(declarations, {
  "stay-loaded-for-their-idle-time": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* hostWith(64, 20);
        yield* Effect.promise(async () => {
          const apps = await Promise.all(
            [
              { used: "/notes", answers: "[]" },
              { used: "/stream", answers: "transaction committed" },
            ].flatMap(({ used, answers }) =>
              [
                { afterMs: PAST_WORKERD_MS, loaded: true },
                { afterMs: 20_000 + PAST_WORKERD_MS, loaded: false },
              ].map(async (asked) => {
                const app = await loadedApp(host);
                expect((await app.call("GET", used)).text, host.output()).toContain(answers);
                return { used, ...asked, app };
              }),
            ),
          );
          const read = await loadedApp(host, host.call);
          const reading = async () => {
            await Promise.all(
              Array.from({ length: 12 }, async (_, at) => {
                await host.pause(at * 3000);
                await host.records();
              }),
            );
            expect(await read.stillLoaded(), "while its records are read").toBe(false);
          };
          await Promise.all([
            reading(),
            ...apps.map(async ({ used, afterMs, loaded, app }) => {
              await host.pause(afterMs);
              expect(await app.stillLoaded(), `${used} after ${afterMs} ms`).toBe(loaded);
            }),
          ]);
        });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "longest-idle-unloads-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const [host, single] = yield* Effect.all([hostWith(2, 0), hostWith(1, 0)], {
          concurrency: "unbounded",
        });
        const idleOnesGo = async () => {
          const calledAgain = await loadedApp(host);
          const longestIdle = await loadedApp(host);
          expect(await calledAgain.stillLoaded(), host.output()).toBe(true);
          const last = await loadedApp(host);
          await host.pause(PAST_WORKERD_MS);
          expect(
            await Promise.all([calledAgain, last].map((app) => app.stillLoaded())),
            host.output(),
          ).toEqual([true, true]);
          expect(await longestIdle.stillLoaded(), host.output()).toBe(false);
        };
        const workMakesRoom = async () => {
          await single.json("POST", `/hold?ms=${PAST_WORKERD_MS + 10_000}`);
          await single.json("POST", "/schedule?in=1000");
          const working = await single.observedUntil(
            ({ wakes }) => wakes.find((wake) => wake.endedAt === null),
            10_000,
          );
          expect(working, single.output()).toBeDefined();
          const idle = await loadedApp(single);
          await single.pause(PAST_WORKERD_MS);
          expect(await idle.stillLoaded(), single.output()).toBe(false);
        };
        yield* Effect.promise(() => Promise.all([idleOnesGo(), workMakesRoom()]));
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
