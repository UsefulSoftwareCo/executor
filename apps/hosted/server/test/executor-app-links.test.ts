import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import {
  another,
  executorAppDatabase,
  executorAppHost,
  installed,
  update,
} from "../testing/executor-app-links.ts";
import declarations from "./executor-app-links.verifies.ts";

const everyone = { linked: ["ada", "bob"], keys: ["ada", "bob"], own: 2 };

tests(declarations, {
  "a-changed-version-starts-with-chosen-accounts": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.activate("bob", another);
        expect(yield* host.active).toBe(another);
        expect(yield* host.links).toEqual({ linked: ["bob"], keys: ["bob"], own: 2 });
        yield* host.setUp("cleo");
        yield* host.setUp("ada");
        expect(yield* host.links).toEqual({ linked: ["bob"], keys: ["bob"], own: 2 });

        yield* host.chooseInstead("bob", "chosen");
        yield* host.activate("ada", update);
        expect(yield* host.links).toEqual({ linked: ["bob"], keys: [], own: 2 });

        yield* host.activate("ada", installed);
        yield* host.setUp("ada");
        yield* host.setUp("cleo");
        expect(yield* host.links).toEqual({ linked: ["bob", "cleo"], keys: ["cleo"], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "updates-keep-every-link": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.update(update);
        expect(yield* host.active).toBe(update);
        expect(yield* host.links).toEqual(everyone);
        yield* host.setUp("cleo");
        expect(yield* host.links).toEqual({
          linked: ["ada", "bob", "cleo"],
          keys: ["ada", "bob", "cleo"],
          own: 2,
        });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "an-account-of-another-app-keeps-its-key": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.linkElsewhere("ada");
        yield* host.activate("cleo", another);
        expect(yield* host.links).toEqual({ linked: [], keys: ["ada"], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "links-and-version-change-together": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.keepKeys;
        expect(Exit.isFailure(yield* Effect.exit(host.activate("bob", another)))).toBe(true);
        expect(yield* host.active).toBe(installed);
        expect(yield* host.links).toEqual(everyone);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
});
