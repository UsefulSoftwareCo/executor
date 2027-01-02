import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { deploys, skillReads, ways } from "../testing/skill-reads.ts";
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
  "an-unreadable-skill-file-is-named": property(
    {
      way: Way,
      guide: Schema.Literals([
        "No header.",
        "---\nname: guide\ndescription: apps 2: fine\n---\n",
        "---\nname: other\ndescription: Fine.\n---\n",
        "---\nname: guide\ndescription: Fine.\nmetadata:\n  version: 1.0\n---\n",
        "---\nname: guide\ndescription: Fine.\nallowed-tools: [Read]\n---\n",
        "---\nname: guide\ndescription: Fine.\n---\n",
      ]),
      apps: Schema.Literals(["0.0.1-beta.152", "0.0.1-beta.153"]),
      packedBy: Schema.Literals(deploys),
      room: Schema.Boolean,
    },
    ({ way, guide, apps, packedBy, room }, { setup: host }) =>
      Effect.gen(function* () {
        const { read, events } = yield* host({ refused: { guide, apps, packedBy, room } });
        const refused = yield* Effect.flip(
          read({ way, app: "served", version: "unnamed", account: true }),
        );
        const otherValues = guide.includes("metadata") || guide.includes("allowed-tools");
        const readable =
          guide.includes("name: guide\ndescription: Fine.") &&
          !(otherValues && apps === "0.0.1-beta.152");
        const unexplained = readable || packedBy === "a deploy today" || !room;
        if (!room) expect(events).not.toContain("read the build");

        expect("skillFile" in refused && refused.skillFile !== undefined).toBe(!unexplained);
        expect(refused).toMatchObject(
          unexplained
            ? { _tag: "AppEvaluationFailed", loading: "skills" }
            : {
                _tag: "AppEvaluationFailed",
                loading: "skills",
                skillFile: {
                  file: "skills/guide/SKILL.md",
                  reason: otherValues
                    ? "text-values"
                    : guide.includes("other")
                      ? "name-mismatch"
                      : "frontmatter",
                },
              },
        );
        expect(refused.message).toContain(
          unexplained ? "this app’s skills" : "skills/guide/SKILL.md",
        );
        expect(refused.message).not.toContain("tool definitions");
      }),
    {
      runs: 24,
      setup: skillReads,
      regressions: {
        "a file the deploy left out": {
          way: "list",
          guide: "No header.",
          apps: "0.0.1-beta.153",
          packedBy: "a deploy today",
          room: true,
        },
        "a file an earlier deploy packed": {
          way: "list",
          guide: "No header.",
          apps: "0.0.1-beta.153",
          packedBy: "an earlier deploy",
          room: true,
        },
        "a file in a build without a module for its files": {
          way: "list",
          guide: "No header.",
          apps: "0.0.1-beta.153",
          packedBy: "a deploy that kept files in the entry",
          room: true,
        },
        "a build that has to wait for memory": {
          way: "list",
          guide: "No header.",
          apps: "0.0.1-beta.153",
          packedBy: "an earlier deploy",
          room: false,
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
