import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import {
  another,
  earlierOrigin,
  executorAppDatabase,
  executorAppHost,
  installed,
  serverOrigin,
  undeployedApp,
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
  "only-versions-executor-supplied-count": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        expect(yield* host.supplied(installed)).toBe(true);
        expect(yield* host.supplied(installed, undeployedApp)).toBe(false);
        yield* host.activate("bob", another);
        expect(yield* host.supplied(another)).toBe(false);
        yield* host.activate("ada", installed);
        yield* host.update(update);
        expect(yield* host.supplied(update)).toBe(true);
        expect(yield* host.supplied(installed)).toBe(false);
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
  "an-earlier-change-ends-automatic-links-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.chooseInstead("bob", "chosen");
        yield* host.linkElsewhere("ada");
        yield* host.changedEarlier;
        expect(yield* host.startServer).toBe("complete");
        expect(yield* host.links).toEqual({ linked: ["bob"], keys: ["ada"], own: 2 });
        yield* host.setUp("cleo");
        yield* host.linkAgain("ada");
        expect(yield* host.startServer).toBe("complete");
        expect(yield* host.links).toEqual({ linked: ["ada", "bob"], keys: ["ada"], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "without-an-earlier-change-links-stay": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        const stays = (status: "complete" | "pending") =>
          Effect.gen(function* () {
            expect(yield* host.startServer).toBe(status);
            expect(yield* host.links).toEqual(everyone);
            yield* host.startOver;
          });
        yield* stays("complete");
        yield* host.changedEarlier;
        yield* host.edited(earlierOrigin);
        yield* stays("complete");
        yield* host.edited(serverOrigin);
        yield* stays("complete");
        yield* host.edited(serverOrigin, "export const mine = true;");
        yield* host.forgetCommit;
        yield* stays("complete");
        yield* host.changedEarlier;
        yield* host.remember({ deployment: null }, ["ada", "bob"]);
        yield* stays("complete");
        yield* host.remember({}, ["ada", "bob"]);
        yield* stays("complete");
        yield* host.damageRecord;
        yield* stays("pending");
        yield* host.remember({ deployment: installed }, ["ada", "bob"]);
        yield* host.loseSource;
        yield* stays("pending");
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "an-app-moved-elsewhere-counts-as-changed": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.changedEarlier;
        yield* host.edited("https://elsewhere.example");
        expect(yield* host.startServer).toBe("complete");
        expect(yield* host.links).toEqual({ linked: [], keys: [], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "the-only-editor-stays-linked": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        const ada = Effect.map(host.links, ({ linked, keys }) => [
          linked.includes("ada"),
          keys.includes("ada"),
        ]);
        const starts = Effect.andThen(host.startServer, host.startOver);
        yield* host.changedEarlier;
        yield* host.remember({ deployment: installed }, ["ada"]);
        yield* host.onlyMember("ada");
        yield* starts;
        expect(yield* ada).toEqual([true, true]);

        yield* host.accepted("bob@example.com");
        yield* starts;
        expect(yield* ada).toEqual([false, false]);
        yield* host.nobodyAccepted;
        yield* host.linkAgain("ada");
        yield* host.join("cleo");
        yield* starts;
        expect(yield* ada).toEqual([false, false]);
        yield* host.onlyMember("ada");
        yield* host.linkAgain("ada");
        yield* host.remember({ deployment: installed }, ["ada", "bob"]);
        yield* starts;
        expect(yield* ada).toEqual([false, false]);
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "links-wait-for-the-address-check": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.changedEarlier;
        expect(yield* host.startWithoutAddressCheck).toBe("pending");
        expect(yield* host.links).toEqual(everyone);
        expect(yield* host.startWithFailingAddressCheck).toBe("pending");
        expect(yield* host.links).toEqual(everyone);
        yield* host.hideAddress;
        expect(yield* host.startWithHalfAnAddressCheck).toBe("pending");
        expect(yield* host.links).toEqual(everyone);
        expect(yield* host.startServer).toBe("complete");
        expect(yield* host.links).toEqual({ linked: [], keys: [], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
  "earlier-links-end-together": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* executorAppHost;
        yield* host.changedEarlier;
        yield* host.keepKeys;
        expect(yield* host.startServer).toBe("pending");
        expect(yield* host.links).toEqual(everyone);
        yield* host.allowKeys;
        expect(yield* host.startServer).toBe("complete");
        expect(yield* host.links).toEqual({ linked: [], keys: [], own: 2 });
      }).pipe(Effect.provide(executorAppDatabase)),
    { runs: 1 },
  ),
});
