import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { maxApps, sharedSearchReads, type SearchRead } from "../testing/shared-search-reads.ts";
import declarations from "./shared-search-reads.verifies.ts";

const Actor = Schema.Literals(["ada", "ben"]);
const Account = Schema.Literals(["first", "second"]);
const Version = Schema.Literals(["active", "inactive"]);
const App = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxApps - 1 }));
const Mismatch = Schema.Literals(["actor", "version", "account", "owner", "already used"]);
const first = { app: 0, version: "active", account: "first", actor: "ada" } as const;

const other = (made: SearchRead, mismatch: typeof Mismatch.Type): SearchRead =>
  mismatch === "actor"
    ? { ...made, actor: made.actor === "ada" ? "ben" : "ada" }
    : mismatch === "version"
      ? { ...made, version: made.version === "active" ? "inactive" : "active" }
      : mismatch === "account"
        ? { ...made, account: made.account === "first" ? "second" : "first" }
        : made;

tests(declarations, {
  "another-sdk-uses-the-batch": property(
    { version: Version, account: Account, actor: Actor },
    (shape, { setup: host }) =>
      Effect.gen(function* () {
        const reads = Array.from({ length: maxApps }, (_, app) => ({ ...shape, app }));
        const alone = yield* Effect.forEach(reads, (read) => host.read("other", read));
        const batch = yield* host.batch(reads, shape.actor);
        const shared = yield* Effect.forEach(reads, (read) => host.read("other", read, batch));

        expect(alone.every(({ statements }) => statements.length > 0)).toBe(true);
        expect(shared.flatMap(({ statements }) => statements)).toEqual([]);
        expect(shared.map(({ answer }) => answer)).toEqual(alone.map(({ answer }) => answer));
      }),
    { runs: 4, setup: sharedSearchReads },
  ),
  "refuses-reads-made-for-something-else": property(
    { app: App, version: Version, account: Account, actor: Actor, mismatch: Mismatch },
    ({ mismatch, ...made }, { setup: host }) =>
      Effect.gen(function* () {
        const asked = other(made, mismatch);
        yield* host.read("other", made);
        yield* host.read("other", asked);
        const alone = yield* host.read("other", asked);
        const batch = yield* host.batch([made], made.actor);
        if (mismatch === "already used")
          expect((yield* host.read("other", made, batch)).statements).toEqual([]);
        const refused = yield* host.read(
          "other",
          asked,
          mismatch === "owner" ? host.ofAnotherOwner(batch) : batch,
        );

        expect(alone.statements.length).toBeGreaterThan(0);
        expect(refused).toEqual(alone);
      }),
    {
      runs: 5,
      setup: sharedSearchReads,
      regressions: Object.fromEntries(
        Mismatch.literals.map((mismatch) => [mismatch, { ...first, mismatch }]),
      ),
    },
  ),
});
