import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { removalIsLate } from "../src/worker/removal-pace.ts";
import { eventually, within, withRemovalHost } from "../testing/app-removal.ts";
import declarations from "./app-removal.verifies.ts";

const hour = 3_600_000;
const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

tests(declarations, {
  "carries-on-alone": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, hasFiles } = yield* host.install("notes");
          const begin = yield* host.hold("begin");
          yield* host.failOnce("finish");
          const asked = yield* host.askToDelete(app);
          yield* begin.reached;
          yield* asked.leave;
          expect(hasFiles()).toBe(true);
          yield* begin.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              40,
            ),
          ).toBe(true);
          expect(hasFiles()).toBe(false);
          expect(host.tried("finish")).toBe(2);
        }),
      ),
    { runs: 1 },
  ),
  "stopped-while-deleting": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, name, hasFiles, answers } = yield* host.install("notes");
          const beside = yield* host.install("beside");
          expect(yield* answers).toBe(200);
          expect(yield* host.listed(app)).toEqual({ deleting: false, served: true });
          const finish = yield* host.hold("finish");
          expect(yield* host.executor.apps.remove({ app })).toEqual({ app, deleting: true });
          yield* finish.reached;
          expect(yield* host.listed(app)).toEqual({ deleting: true, served: false });
          expect(yield* host.served(app)).toBe(false);
          expect(yield* Effect.orElseSucceed(answers, () => 0)).not.toBe(200);
          expect(yield* Effect.flip(host.redeploy(app))).toMatchObject({
            _tag: "VersionBuildFailed",
            reason: expect.stringContaining("being deleted"),
          });
          expect(yield* Effect.flip(host.redeployToday(app))).toMatchObject({
            _tag: "VersionBuildFailed",
            reason: expect.stringContaining("being deleted"),
          });
          expect(yield* host.deployBesideControl(app)).toMatchObject({
            ok: false,
            error: { reason: "AppRemoved" },
          });
          expect((yield* Effect.exit(host.restart(app)))._tag).toBe("Failure");
          expect(yield* Effect.flip(host.rename(app, "letters"))).toMatchObject({
            _tag: "AppNotFound",
          });
          expect(yield* Effect.flip(host.allowUpdates(app))).toMatchObject({
            _tag: "AppNotFound",
          });
          expect((yield* Effect.exit(host.restore(app)))._tag).toBe("Failure");
          expect((yield* Effect.exit(host.install(name)))._tag).toBe("Failure");
          expect(yield* host.reportsLate(app)).toEqual([
            `App ${app} is not cleaned up yet: 6 failed tries since 1970-01-01T00:00:00.000Z, now at "remove the app's files"`,
          ]);
          yield* finish.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              10,
            ),
          ).toBe(true);
          expect(hasFiles()).toBe(false);
          expect(yield* beside.answers).toBe(200);
          expect(beside.hasFiles()).toBe(true);
          const again = yield* host.install(name);
          expect(again.app).not.toBe(app);
          expect(again.hasFiles()).toBe(true);
          expect(yield* host.executor.apps.remove({ app: again.app })).toEqual({ app: again.app });
          expect(again.hasFiles()).toBe(false);
          expect(yield* host.listed(again.app)).toBeUndefined();
        }),
      ),
    { runs: 1 },
  ),
  "refuses-calls-from-the-start": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, answers } = yield* host.install("notes");
          expect(yield* answers).toBe(200);
          const begin = yield* host.hold("begin");
          const asked = yield* host.askToDelete(app);
          yield* begin.reached;
          expect(yield* answers).toBe(404);
          yield* asked.leave;
          yield* begin.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              40,
            ),
          ).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "unlinks-accounts-first": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, answers } = yield* host.install("notes");
          yield* host.linkAccount(app);
          expect(
            yield* eventually(
              Effect.map(host.hooks(app), (hooks) => hooks[0]?.state === "delivered"),
              20,
            ),
          ).toBe(true);
          expect(yield* host.hooks(app)).toEqual([
            { kind: "linked", state: "delivered", error: null },
          ]);
          const finish = yield* host.hold("finish");
          expect(yield* host.executor.apps.remove({ app })).toEqual({ app, deleting: true });
          yield* finish.reached;
          expect(yield* host.hooks(app)).toEqual([
            { kind: "linked", state: "delivered", error: null },
            { kind: "unlinking", state: "delivered", error: null },
          ]);
          expect(yield* Effect.orElseSucceed(answers, () => 0)).not.toBe(200);
          yield* finish.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              10,
            ),
          ).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "unlinks-after-a-restart": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app } = yield* host.install("notes");
          yield* host.linkAccount(app);
          expect(
            yield* eventually(
              Effect.map(host.hooks(app), (hooks) => hooks[0]?.state === "delivered"),
              20,
            ),
          ).toBe(true);
          const start = yield* host.hold("start");
          const finish = yield* host.hold("finish");
          const asked = yield* host.askToDelete(app);
          yield* start.reached;
          yield* asked.leave;
          yield* host.restarted;
          yield* start.release;
          yield* finish.reached;
          expect(yield* host.hooks(app)).toEqual([
            { kind: "linked", state: "delivered", error: null },
            { kind: "unlinking", state: "delivered", error: null },
          ]);
          yield* finish.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              20,
            ),
          ).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "removes-an-app-whose-unlink-fails-or-hangs": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.forEach(
          [
            { unlinking: "fails", error: "The hook failed with", withinMs: 10_000 },
            { unlinking: "hangs", error: "did not answer within", withinMs: 50_000 },
          ] as const,
          ({ unlinking, error, withinMs }) =>
            Effect.gen(function* () {
              const { app, hasFiles } = yield* host.install(unlinking);
              yield* host.linkAccount(app, unlinking);
              expect(
                yield* eventually(
                  Effect.map(host.hooks(app), (hooks) => hooks[0]?.state === "delivered"),
                  20,
                ),
              ).toBe(true);
              const finish = yield* host.hold("finish");
              const asked = yield* host.askToDelete(app);
              expect(yield* within(finish.reached, withinMs), unlinking).toBe(true);
              expect(yield* host.hooks(app)).toEqual([
                { kind: "linked", state: "delivered", error: null },
                { kind: "unlinking", state: "failed", error: expect.stringContaining(error) },
              ]);
              yield* asked.leave;
              yield* finish.release;
              expect(
                yield* eventually(
                  Effect.map(host.listed(app), (found) => !found),
                  10,
                ),
                unlinking,
              ).toBe(true);
              expect(hasFiles()).toBe(false);
            }),
          { discard: true },
        ),
      ),
    { runs: 1 },
  ),
  "asks-once-for-an-app-that-may-not-start": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app } = yield* host.install("notes");
          yield* host.linkAccount(app);
          expect(
            yield* eventually(
              Effect.map(host.hooks(app), (hooks) => hooks[0]?.state === "delivered"),
              20,
            ),
          ).toBe(true);
          const starts = yield* host.mayNotStart;
          const finish = yield* host.hold("finish");
          const asked = yield* host.askToDelete(app);
          expect(yield* within(finish.reached, 50_000)).toBe(true);
          expect(starts.asked()).toBe(1);
          expect(yield* host.hooks(app)).toMatchObject([{ kind: "linked" }, { state: "pending" }]);
          yield* asked.leave;
          yield* finish.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              10,
            ),
          ).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "survives-a-restart": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, hasFiles } = yield* host.install("notes");
          const finish = yield* host.hold("finish");
          const asked = yield* host.askToDelete(app);
          yield* finish.reached;
          yield* asked.leave;
          yield* host.restarted;
          yield* finish.release;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found && host.tried("finish") >= 2),
              40,
            ),
          ).toBe(true);
          expect(hasFiles()).toBe(false);
        }),
      ),
    { runs: 1 },
  ),
  "finished-beside-an-older-host": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, name } = yield* host.install("notes");
          yield* host.answersLikeAnOlderHost;
          expect(yield* host.executor.apps.remove({ app })).toEqual({ app });
          expect(yield* host.listed(app)).toBeUndefined();
          expect((yield* host.install(name)).app).not.toBe(app);
        }),
      ),
    { runs: 1 },
  ),
  "keeps-what-it-can-go-back-to": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, hasFiles } = yield* host.install("notes");
          const kept = yield* host.keepsRemoved;
          expect(yield* host.giveBack(app)).toMatchObject({
            ok: false,
            error: { reason: "NotGivenBack" },
          });
          const asked = yield* host.askToDelete(app);
          expect(
            yield* eventually(
              Effect.sync(() => kept.begun.length >= 2),
              40,
            ),
          ).toBe(true);
          yield* asked.leave;
          expect(kept.begun[0]).toEqual({ restorePoint: expect.stringMatching(/./u) });
          expect(yield* host.listed(app)).toEqual({ deleting: true, served: false });
          expect(kept.held()).toBe(0);
          expect(host.tried("finish")).toBe(0);
          yield* kept.saves;
          expect(
            yield* eventually(
              Effect.map(host.listed(app), (found) => !found),
              60,
            ),
          ).toBe(true);
          expect(kept.held()).toBe(3);
          expect(hasFiles()).toBe(true);
        }),
      ),
    { runs: 1 },
  ),
  "asks-again-before-every-try": property(
    {},
    () =>
      withRemovalHost((host) =>
        Effect.gen(function* () {
          const { app, hasFiles } = yield* host.install("notes");
          const kept = yield* host.keepsRemoved;
          yield* kept.saves;
          yield* kept.refusesAfterFirstFiles;
          const asked = yield* host.askToDelete(app);
          expect(
            yield* eventually(
              Effect.sync(() => kept.held() === 1),
              20,
            ),
          ).toBe(true);
          yield* asked.leave;
          const begun = kept.begun.length;
          expect(
            yield* eventually(
              Effect.sync(() => kept.begun.length > begun || kept.held() > 1),
              40,
            ),
          ).toBe(true);
          expect(kept.held()).toBe(1);
          expect(host.tried("finish")).toBe(0);
          expect(hasFiles()).toBe(true);
          expect(yield* host.listed(app)).toEqual({ deleting: true, served: false });
        }),
      ),
    { runs: 1 },
  ),
  "late-after-an-hour-or-six-failures": property(
    {
      failures: between(0, 12),
      elapsed: between(0, 2 * hour),
      since: between(0, 1_000_000),
    },
    ({ failures, elapsed, since }) =>
      Effect.sync(() =>
        expect(removalIsLate({ failures, since }, since + elapsed)).toBe(
          failures >= 6 || elapsed >= hour,
        ),
      ),
    { runs: 200 },
  ),
});
