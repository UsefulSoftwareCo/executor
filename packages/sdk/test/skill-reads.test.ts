import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { skillReads, ways } from "../testing/skill-reads.ts";
import declarations from "./skill-reads.verifies.ts";

const Way = Schema.Literals(ways);
const App = Schema.Literals(["served", "packaged"]);
const Version = Schema.Literals(["unnamed", "active", "inactive"]);
const cases = (["unnamed", "active", "inactive"] as const).flatMap((version) =>
  (["served", "packaged"] as const).flatMap((app) =>
    [true, false].map((account) => ({ way: "bundle" as const, app, version, account })),
  ),
);
const every = Object.fromEntries(
  cases.map((read) => [
    `${read.app}, ${read.version}, ${read.account ? "an account" : "no account"}`,
    read,
  ]),
);

tests(declarations, {
  "app-and-version-in-one-statement": property(
    { way: Way, app: App, version: Version, account: Schema.Boolean },
    (read, { setup: host }) =>
      Effect.gen(function* () {
        const { read: skills, statements } = yield* host();
        const { sent, beforeAnyAnswer } = yield* statements(skills(read));
        const from = (table: string) =>
          sent.filter((text) => text.toLowerCase().includes(`from "${table}"`));

        expect(from("executor_apps")).toHaveLength(1);
        expect(from("executor_accounts")).toHaveLength(read.account ? 1 : 0);
        expect(beforeAnyAnswer).toBe(read.account ? 2 : 1);
        expect(sent).toHaveLength(
          1 + (read.account ? 1 : 0) + (read.version === "inactive" ? 1 : 0),
        );
      }),
    { runs: 6, setup: skillReads, regressions: every },
  ),
  "serves-the-version-asked-for": property(
    {
      way: Way,
      app: App,
      version: Schema.Literals(["unnamed", "active", "inactive", "of another app"]),
      account: Schema.Boolean,
    },
    (read, { setup: host }) =>
      Effect.gen(function* () {
        const { read: skills } = yield* host();
        const outcome = yield* Effect.result(skills(read));
        const served = `dpl_${read.app}_${read.version === "inactive" ? "inactive" : "active"}`;

        expect(outcome).toMatchObject(
          read.version === "of another app"
            ? { failure: { _tag: "VersionNotFound" } }
            : { success: { version: served, guide: served } },
        );
      }),
    {
      runs: 6,
      setup: skillReads,
      regressions: {
        ...every,
        "another app's version": {
          way: "bundle",
          app: "served",
          version: "of another app",
          account: true,
        },
      },
    },
  ),
  "another-owners-app-is-not-found": property(
    {
      way: Way,
      app: App,
      version: Schema.Literals(["unnamed", "active", "inactive", "of another app"]),
      account: Schema.Boolean,
    },
    (read, { setup: host }) =>
      Effect.gen(function* () {
        const { read: skills, events } = yield* host();
        const outcome = yield* Effect.result(skills(read, "globex"));

        expect(outcome).toMatchObject({ failure: { _tag: "AppNotFound" } });
        expect(events).toEqual([]);
      }),
    { runs: 6, setup: skillReads, regressions: every },
  ),
  "failed-accounts-name-no-app": property(
    { way: Way, version: Version },
    ({ way, version }, { setup: host }) =>
      Effect.gen(function* () {
        const { read, withUnreadableAccounts } = yield* host();
        const outcome = (owner: "acme" | "globex") =>
          Effect.result(
            withUnreadableAccounts(read({ way, app: "served", version, account: true }, owner)),
          );

        expect(yield* outcome("acme")).toMatchObject({ failure: { _tag: "StorageError" } });
        expect(yield* outcome("globex")).toMatchObject({ failure: { _tag: "AppNotFound" } });
      }),
    {
      runs: 6,
      setup: skillReads,
      regressions: Object.fromEntries(
        ways.flatMap((way) =>
          (["unnamed", "active", "inactive"] as const).map((version) => [
            `${way}, ${version}`,
            { way, version },
          ]),
        ),
      ),
    },
  ),
  "access-lost-during-a-load-is-refused": property(
    {
      way: Way,
      held: Schema.Literals(["stored", "shared"]),
      version: Version,
      revokes: Schema.Boolean,
    },
    ({ way, held, version, revokes }, { setup: host }) =>
      Effect.gen(function* () {
        const { readWhileAccessChanges, events } = yield* host({ held });
        const outcome = yield* readWhileAccessChanges(
          { way, app: "served", version, account: true },
          revokes,
        );

        expect(events).toEqual(["loaded", "checked app_served for owner_acme"]);
        expect(Exit.isSuccess(outcome)).toBe(!revokes);
      }),
    {
      runs: 6,
      setup: skillReads,
      regressions: Object.fromEntries(
        (["stored", "shared"] as const).flatMap((held) =>
          [true, false].map((revokes) => [
            `${held}, ${revokes ? "withdrawn" : "kept"}`,
            { way: "bundle" as const, held, version: "active" as const, revokes },
          ]),
        ),
      ),
    },
  ),
});
