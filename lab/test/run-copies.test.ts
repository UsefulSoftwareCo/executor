import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  clear,
  clearAsIfIn,
  copies,
  copiesIn,
  copyBesideAClosedFolder,
  ended,
  isGivenUp,
  leaveLock,
  makeCheckout,
  mountInAContainer,
  startRun,
  stateOf,
  temporaryFolder,
} from "./run-copies-made.ts";
import declarations from "./run-copies.verifies.ts";

const kinds = Object.keys(copies) as Array<keyof typeof copies>;

const protections = [
  "a checkout",
  "another clearing",
  "/var/tmp",
  "/private/var/tmp",
  "/mnt/a-drive",
  "/media/a-drive",
  "/Volumes/A",
] as const;

tests(declarations, {
  "only-copies-without-a-run-are-removed": property(
    {
      twiceAtOnce: Schema.Boolean,
      killedClearing: Schema.Boolean,
      temporary: Schema.Literals(["/tmp", "/home/tmp", "/private/tmp"]),
      protectedBy: Schema.Literals(protections),
    },
    ({ twiceAtOnce, killedClearing, temporary, protectedBy }) =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(stateOf(copyBesideAClosedFolder(yield* temporaryFolder))).toBe("in its place");
          const makeAll = (directory: string) =>
            Effect.forEach(
              kinds,
              (kind) => Effect.map(copies[kind].make(directory), (copy) => ({ kind, copy })),
              { concurrency: "unbounded" },
            );
          const states = (all: ReadonlyArray<{ kind: keyof typeof copies; copy: string }>) =>
            all.map(({ kind, copy }) => [kind, stateOf(copy)]);

          const directory = yield* temporaryFolder;
          const all = yield* makeAll(directory);
          if (killedClearing) leaveLock(directory, "a killed run");
          const clearing = clearAsIfIn(temporary, directory);
          yield* Effect.all(twiceAtOnce ? [clearing, clearing] : [clearing], {
            concurrency: "unbounded",
          });
          expect(states(all)).toEqual(
            kinds.map((kind) => [kind, copies[kind].stays ? "in its place" : "gone"]),
          );

          const safe = yield* temporaryFolder;
          const kept = yield* makeAll(safe);
          const allStay = kinds.map((kind) => [kind, "in its place"]);
          yield* Effect.scoped(Effect.andThen(mountInAContainer(safe), clear(safe)));
          expect(states(kept)).toEqual(allStay);
          if (protectedBy === "a checkout") makeCheckout(safe);
          if (protectedBy === "another clearing") leaveLock(safe, "a live run");
          yield* clearAsIfIn(protectedBy.startsWith("/") ? protectedBy : temporary, safe);
          expect(states(kept)).toEqual(allStay);
        }),
      ),
    { runs: 16 },
  ),
  "a-stopped-run-gives-up-its-copy": property(
    { signal: Schema.Literals(["SIGINT", "SIGTERM", "SIGHUP"]) },
    ({ signal }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryFolder;
          const { run, copy } = yield* startRun(directory);
          run.kill(signal);
          yield* Effect.promise(() => ended(run));
          expect(run.exitCode).toBe(130);
          expect(isGivenUp(copy)).toBe(true);
          yield* clear(directory);
          expect(copiesIn(directory)).toEqual([]);
        }),
      ),
    { runs: 6 },
  ),
  "a-half-removed-copy-can-still-be-cleared": property(
    {
      removed: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
      left: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 20 })),
    },
    ({ removed, left }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryFolder;
          const { run, copy } = yield* startRun(directory);
          run.stdin.write(`${removed + left} ${left}\n`);
          yield* Effect.promise(() => ended(run));
          expect(run.signalCode).toBe("SIGKILL");
          expect(stateOf(copy)).toBe("in its place");
          yield* clear(directory);
          expect(copiesIn(directory)).toEqual([]);
        }),
      ),
    { runs: 10 },
  ),
});
