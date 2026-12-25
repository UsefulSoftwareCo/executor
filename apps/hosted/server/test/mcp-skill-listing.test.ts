import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema, Struct } from "effect";
import {
  listedApp,
  listedVersion,
  makeStepClock,
  outcome,
  roundTripMillis,
  skillListings,
  type Fault,
  type ListedAppShape,
} from "../testing/mcp-skill-listing.ts";
import {
  leftOut,
  listedLate,
  replay,
  shownWrongly,
  startedLate,
} from "../testing/skill-listing-histories.ts";
import declarations from "./mcp-skill-listing.verifies.ts";

const Slot = Schema.Literals(["none", "one", "many"]);
const [First, Second] = [Schema.Literal(0), Schema.Literal(1)];
const Accounts = Schema.Union([
  Schema.Tuple([]),
  Schema.Tuple([First]),
  Schema.Tuple([Second]),
  Schema.Tuple([First, Second]),
]);
const App = Schema.Struct({
  mine: Slot,
  team: Slot,
  own: Accounts,
  shared: Accounts,
  audience: Schema.Literals(["everyone", "everyone", "ada's group", "another group", "ada", "ben"]),
  skills: Schema.Literals(["served", "served", "packaged"]),
});
const Role = Schema.Literals(["member", "admin", "owner"]);
const Grant = Schema.Union([
  Schema.Literal("everything"),
  Schema.Struct({
    apps: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }))),
    pinned: Accounts,
  }),
]);
const plain: typeof App.Type = {
  mine: "none",
  team: "none",
  own: [],
  shared: [],
  audience: "everyone",
  skills: "served",
};
const withAccount: typeof App.Type = { ...plain, mine: "one", own: [0] };
const many = (count: number, shape: ListedAppShape) => Array.from({ length: count }, () => shape);

const readingApps = 4 * roundTripMillis;
const isRecheck = (statement: string) =>
  statement.includes("as access,") ||
  statement.includes("as policies") ||
  statement.includes('AS "credentialGeneration" FROM') ||
  statement.includes("token check");

const isOwnCheck = (statement: string) => statement.includes("count(*)::int");

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Kinds = Schema.Array(
  Schema.Literals(["mine", "mine", "team", "both", "neither", "grouped", "packaged"]),
);
const Slow = Schema.Array(
  Schema.Struct({ app: between(0, 11), millis: Schema.Literals([60, 300, 1_000]) }),
).check(Schema.isMaxLength(3));
const Changes = Schema.Array(
  Schema.Struct({
    kind: Schema.Literals([
      "withdraw",
      "share again",
      "leave the group",
      "switch my account",
      "unlink my account",
      "link my account",
      "switch the team's account",
      "unlink the team's account",
      "link the team's account",
    ]),
    app: between(0, 11),
    at: between(0, 1_200),
  }),
);
const Faults = Schema.Literals(["fails", "hangs"]);
// external: Postgres stops a cancelled statement within a round trip. When it cannot be reached, the
// client gives the connection up after five seconds.
const faultOf = (fault: typeof Faults.Type, stopping: number = roundTripMillis): Fault =>
  fault === "fails" ? "fails" : { hangs: 8_000, stopping };
const everyApp = <A>(count: number, value: (app: number) => A) =>
  Array.from({ length: count }, (_, app) => value(app));

const listReads = {
  "access to every app": (statement: string) => statement.includes("as policies"),
  "every app": (statement: string) =>
    /from\s+"executor_apps"[^]*"executor_deployments"[^]* in \(/i.test(statement),
  "every account": (statement: string) => /from\s+"executor_accounts"/i.test(statement),
};
const firstTimes = (
  times: number,
  reads: (statement: string) => boolean,
  fault: Fault,
): ((statement: string) => Fault | undefined) => {
  let met = 0;
  return (statement) => (reads(statement) && ++met <= times ? fault : undefined);
};
const forSeveralApps = (statement: string) => / in \(\$\d+, ?\$\d+, ?\$\d+/i.test(statement);

const readOneByOne = {
  "one app, kept": { count: 1, kept: true, shown: { 400: 1, 600: 1, 800: 1 } },
  "one app, its code runs": { count: 1, kept: false, shown: { 400: 1, 600: 1, 800: 1 } },
  "three apps, kept": { count: 3, kept: true, shown: { 400: 3, 600: 3, 800: 0 } },
  "three apps, their code runs": { count: 3, kept: false, shown: { 400: 3, 600: 3, 800: 1 } },
  "eleven apps, kept": { count: 11, kept: true, shown: { 400: 1, 600: 0, 800: 0 } },
  "eleven apps, their code runs": { count: 11, kept: false, shown: { 400: 1, 600: 0, 800: 0 } },
} as const;
const slowLists = Struct.keys(readOneByOne);
const slowMillis = [400, 600, 800] as const;

tests(declarations, {
  "reads-its-apps-together": property(
    { account: Schema.Boolean, kept: Schema.Boolean },
    ({ account, kept }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const listed = yield* Effect.forEach([1, 50], (count) =>
          Effect.gen(function* () {
            const host = yield* listingHost(many(count, account ? withAccount : plain), {
              time: makeStepClock(),
            });
            const list = yield* host.passTime(host.connect);
            if (kept) yield* host.passTime(list);
            const { value, statements } = yield* host.counted(list);
            expect(value).toHaveLength(count);
            const [discovery, ...rechecks] = statements.filter(isRecheck);
            expect(discovery).toBeDefined();
            return {
              once: statements.filter((statement) => !isRecheck(statement)).toSorted(),
              rechecks: rechecks.length,
            };
          }).pipe(Effect.scoped),
        );
        const shape = (statement: string) =>
          statement.replace(/\$\d+/g, "$").replace(/\(\$(?:, ?\$)*\)/g, "($)");

        expect(listed[1]?.once.map(shape)).toEqual(listed[0]?.once.map(shape));
        expect(listed[0]?.once.length).toBeLessThanOrEqual(6);
        expect(listed[0]?.rechecks).toBeLessThanOrEqual(kept ? 2 : 6);
        expect(listed[1]?.rechecks).toBeLessThan(kept ? 50 / 2 : 50 * 3);
      }),
    {
      runs: 1,
      setup: skillListings,
      regressions: {
        "kept skills, an account each": { account: true, kept: true },
        "skills from the app, an account each": { account: true, kept: false },
      },
    },
  ),
  "same-skills-as-one-by-one": property(
    { apps: Schema.Array(App).check(Schema.isBetweenLength(1, 6)), role: Role, grant: Grant },
    ({ apps, role, grant }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const host = yield* listingHost(apps, { role });
        host.world.grant = grant;
        const together = yield* host.backend(grant);
        const alone = yield* host.backend(grant);
        const listing = apps.map((_app, index) => listedApp(index));
        const read = (backend: typeof alone, options: object) =>
          Effect.forEach(
            listing,
            (app, index) =>
              outcome(
                Effect.map(
                  backend.bundleSkills(
                    { app, version: listedVersion(index), accounts: { app: {} } },
                    { refreshStale: false, ...options },
                  ),
                  ({ skills }) => skills.map(({ description }) => description),
                ),
              ),
            { concurrency: "unbounded" },
          );
        const expected = yield* read(alone, {});
        expect(yield* read(together, { listing })).toEqual(expected);

        const list = yield* host.connect;
        expect(yield* list).toEqual(
          expected.flatMap((answer) => ("answered" in answer ? answer.answered : [])),
        );
      }),
    {
      runs: 4,
      setup: skillListings,
      regressions: {
        "every audience, with app and user accounts": {
          role: "member",
          grant: "everything",
          apps: (["everyone", "ada's group", "another group", "ada", "ben"] as const).map(
            (audience) => ({
              mine: "many" as const,
              team: "one" as const,
              own: [0, 1] as const,
              shared: [0] as const,
              audience,
              skills: "served" as const,
            }),
          ),
        },
        "a connection limited to one account": {
          role: "owner",
          grant: { apps: [0, 1, 2], pinned: [1] },
          apps: [
            { ...plain, mine: "many", own: [0, 1] },
            { ...plain, mine: "one", own: [0] },
            { ...plain, team: "many", shared: [0, 1] },
            withAccount,
          ],
        },
      },
    },
  ),
  "access-lost-during-a-load-is-refused": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 12 })),
      lost: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 })),
      from: Schema.Literals(["the app", "the kept copy", "the package"]),
      account: Schema.Boolean,
    },
    ({ count, lost, from, account }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const app = lost % count;
        const shape = account ? withAccount : plain;
        const host = yield* listingHost(
          many(count, from === "the package" ? { ...shape, skills: "packaged" } : shape),
          { stored: true },
        );
        const list = yield* host.connect;
        const everything = yield* list;
        const { running } = yield* host.whileLoading({
          list,
          app,
          from,
          change: host.withdraw(app),
        });

        expect(running).toHaveLength(count - 1);
        expect(running).toEqual(
          everything.filter((skill) => !` ${skill} `.includes(` app_${app} `)),
        );
      }),
    {
      runs: 3,
      setup: skillListings,
      regressions: Object.fromEntries(
        (["the app", "the kept copy", "the package"] as const).map((from) => [
          `skills from ${from}`,
          { count: 10, lost: 3, from, account: from !== "the package" },
        ]),
      ),
    },
  ),
  "a-changed-account-is-not-used": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
      from: Schema.Literals(["the app", "the kept copy"]),
      whose: Schema.Literals(["mine", "team"]),
    },
    ({ count, from, whose }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const shape = { ...plain, mine: "one", team: "one", own: [0], shared: [0] } as const;
        const host = yield* listingHost(many(count, shape), { stored: true });
        const list = yield* host.connect;
        if (from === "the kept copy") yield* list;
        const { running } = yield* host.whileLoading({
          list,
          app: 0,
          from,
          change: host.relink(0, whose, 0, 1),
        });

        const [changed, ...others] = running;
        expect(changed).toBe(
          whose === "mine"
            ? "app_0 run with acc_ben_0 acc_ada_1"
            : "app_0 run with acc_ben_1 acc_ada_0",
        );
        expect(others).toEqual(
          Array.from(
            { length: count - 1 },
            (_, index) => `app_${index + 1} run with acc_ben_0 acc_ada_0`,
          ),
        );
      }),
    { runs: 3, setup: skillListings },
  ),
  "whatever-changes-as-read-now": property(
    {
      apps: Kinds.check(Schema.isBetweenLength(1, 12)),
      kept: Schema.Boolean,
      slow: Slow,
      changes: Changes.check(Schema.isBetweenLength(1, 3)),
      lists: Schema.Array(between(0, 900)).check(Schema.isMaxLength(2)),
      slowCheck: Schema.Boolean,
    },
    ({ lists, slowCheck, ...history }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const replayed = yield* replay(
          listingHost,
          { ...history, lists: [0, ...lists] },
          slowCheck
            ? firstTimes(1, isOwnCheck, { hangs: 300, stopping: roundTripMillis })
            : undefined,
        );

        expect(shownWrongly(replayed, "loaded")).toEqual([]);
        expect(leftOut(replayed)).toEqual([]);
        expect(Math.max(0, ...startedLate(replayed))).toBeLessThanOrEqual(readingApps);
      }),
    {
      runs: 12,
      setup: skillListings,
      regressions: {
        "access lost while an app is read again for its new account": {
          apps: ["mine"],
          kept: false,
          slow: [{ app: 0, millis: 1_000 }],
          changes: [
            { kind: "switch my account", app: 0, at: 700 },
            { kind: "withdraw", app: 0, at: 1_900 },
          ],
          lists: [],
          slowCheck: false,
        },
        "an account replaced while its app waits for a turn": {
          apps: everyApp(10, () => "mine" as const),
          kept: false,
          slow: everyApp(8, (app) => ({ app, millis: 1_000 })),
          changes: [{ kind: "switch my account", app: 9, at: 600 }],
          lists: [],
          slowCheck: false,
        },
        "an account linked for everyone replaced after it was checked": {
          apps: ["team"],
          kept: false,
          slow: [],
          changes: [{ kind: "switch the team's account", app: 0, at: 450 }],
          lists: [],
          slowCheck: true,
        },
        "an account linked for everyone while its app waits": {
          apps: everyApp(10, () => "team" as const),
          kept: false,
          slow: everyApp(8, (app) => ({ app, millis: 1_000 })),
          changes: [
            { kind: "unlink the team's account", app: 9, at: 10 },
            { kind: "link the team's account", app: 9, at: 600 },
          ],
          lists: [],
          slowCheck: false,
        },
      },
    },
  ),
  "a-lost-list-read-reads-each-app": property(
    {
      apps: Kinds.check(Schema.isBetweenLength(1, 12)),
      kept: Schema.Boolean,
      slow: Slow,
      changes: Changes.check(Schema.isMaxLength(2)),
      read: Schema.Literals(["access to every app", "every app", "every account"]),
      fault: Faults,
      times: Schema.Literals([1, 2]),
    },
    ({ read, fault, times, ...history }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const replayed = yield* replay(
          listingHost,
          { ...history, lists: [0] },
          firstTimes(times, listReads[read], faultOf(fault)),
        );

        expect(shownWrongly(replayed, "began", 3 * readingApps)).toEqual([]);
        expect(leftOut(replayed)).toEqual([]);
      }),
    {
      runs: 6,
      setup: skillListings,
      regressions: Object.fromEntries(
        (["withdraw", "switch my account"] as const).flatMap((kind) =>
          (["access to every app", "every app"] as const).flatMap((read) =>
            Faults.literals.map((fault) => [
              `${read} ${fault}, then ${kind} while an app waits`,
              {
                apps: everyApp(12, (app) =>
                  kind === "withdraw" && app === 9 ? ("packaged" as const) : ("mine" as const),
                ),
                kept: false,
                slow: everyApp(8, (app) => ({ app, millis: 1_000 as const })),
                changes: [{ kind, app: 9, at: fault === "hangs" ? 2_200 : 900 }],
                read,
                fault,
                times: 2 as const,
              },
            ]),
          ),
        ),
      ),
    },
  ),
  "a-read-lost-once-is-made-once-more": property(
    {
      count: between(2, 40),
      kept: Schema.Boolean,
      read: Schema.Literals(["access to every app", "every app", "every account"]),
      fault: Faults,
    },
    ({ count, kept, read, fault }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const history = {
          apps: everyApp(count, () => "mine" as const),
          kept,
          slow: [],
          changes: [],
          lists: [0],
        };
        const undisturbed = yield* replay(listingHost, history);
        const disturbed = yield* replay(
          listingHost,
          history,
          firstTimes(1, listReads[read], faultOf(fault)),
        );

        expect(leftOut(disturbed)).toEqual([]);
        expect(disturbed.statements.length).toBeLessThanOrEqual(undisturbed.statements.length + 4);
      }),
    {
      runs: 1,
      setup: skillListings,
      regressions: Object.fromEntries(
        (["access to every app", "every app", "every account"] as const).flatMap((read) =>
          Faults.literals.map((fault) => [
            `${read} ${fault}`,
            { count: 20, kept: true, read, fault },
          ]),
        ),
      ),
    },
  ),
  "a-slow-database-empties-no-list": property(
    { list: Schema.Literals(slowLists), millis: Schema.Literals(slowMillis) },
    ({ list, millis }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const { count, kept, shown } = readOneByOne[list];
        const { answers } = yield* replay(
          listingHost,
          {
            apps: everyApp(count, () => "mine" as const),
            kept,
            slow: [],
            changes: [],
            lists: [0],
          },
          () => ({ hangs: millis - roundTripMillis, stopping: roundTripMillis }),
        );

        expect(answers[0]?.skills.length).toBeGreaterThanOrEqual(shown[millis]);
      }),
    {
      runs: 1,
      setup: skillListings,
      regressions: Object.fromEntries(
        slowLists.flatMap((list) =>
          slowMillis.map((millis) => [`${list}, ${millis} ms a statement`, { list, millis }]),
        ),
      ),
    },
  ),
  "a-replaced-key-starts-no-code": property(
    {
      count: between(9, 16),
      whose: Schema.Literals(["mine", "team", "both"]),
      at: between(400, 1_200),
      again: Schema.Boolean,
    },
    ({ count, whose, at, again }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const kind =
          whose === "team"
            ? ("replace the team's credentials" as const)
            : ("replace my credentials" as const);
        const replayed = yield* replay(listingHost, {
          apps: everyApp(count, () => whose),
          kept: false,
          slow: everyApp(8, (app) => ({ app, millis: 1_000 })),
          changes: [{ kind, app: 0, at }, ...(again ? [{ kind, app: 0, at: at + 50 }] : [])],
          lists: [0],
        });

        expect(replayed.loads.map(({ app }) => app).toSorted((a, b) => a - b)).toEqual(
          everyApp(count, (app) => app),
        );
        expect(Math.max(0, ...startedLate(replayed))).toBeLessThanOrEqual(readingApps);
        expect(leftOut(replayed)).toEqual([]);
      }),
    {
      runs: 2,
      setup: skillListings,
      regressions: {
        "my key replaced while eight apps load": { count: 9, whose: "mine", at: 600, again: false },
        "one of two keys replaced": { count: 9, whose: "both", at: 600, again: false },
        "the team's key replaced twice": { count: 12, whose: "team", at: 600, again: true },
      },
    },
  ),
  "a-lost-check-leaves-out-one-app": property(
    {
      apps: Kinds.check(Schema.isBetweenLength(1, 12)),
      kept: Schema.Boolean,
      changes: Changes.check(Schema.isMaxLength(1)),
      from: between(7, 45),
      lasts: Schema.Boolean,
      fault: Faults,
    },
    ({ from, lasts, fault, ...history }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const replayed = yield* replay(
          listingHost,
          { ...history, slow: [], lists: [0] },
          (statement, position) =>
            (lasts ? position >= from && forSeveralApps(statement) : position === from)
              ? faultOf(fault, lasts ? roundTripMillis : 5_000)
              : undefined,
        );

        expect(shownWrongly(replayed, "loaded")).toEqual([]);
        expect(leftOut(replayed).length).toBeLessThanOrEqual(lasts ? 0 : 1);
      }),
    {
      runs: 10,
      setup: skillListings,
      regressions: {
        "a check of eight kept apps fails": {
          apps: everyApp(12, () => "mine" as const),
          kept: true,
          changes: [],
          from: 7,
          lasts: true,
          fault: "fails",
        },
        "a check of eight kept apps hangs": {
          apps: everyApp(40, () => "mine" as const),
          kept: true,
          changes: [],
          from: 8,
          lasts: false,
          fault: "hangs",
        },
        "every check of several kept apps hangs": {
          apps: everyApp(24, () => "mine" as const),
          kept: true,
          changes: [],
          from: 7,
          lasts: true,
          fault: "hangs",
        },
      },
    },
  ),
  "a-lost-connection-starts-no-code": property(
    {
      count: between(1, 24),
      kept: Schema.Boolean,
      change: Schema.Literals(["revoke", "allow my second account", "allow the first half"]),
      at: between(0, 3_000),
      millis: Schema.Literals([200, 1_000]),
      stuck: Schema.Boolean,
    },
    ({ count, kept, change, at, millis, stuck }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const replayed = yield* replay(
          listingHost,
          {
            apps: everyApp(count, () => "mine" as const),
            kept,
            slow: everyApp(count, (app) => ({ app, millis })),
            changes: [{ kind: change, app: 0, at }],
            lists: [0],
          },
          stuck ? firstTimes(1, isOwnCheck, { hangs: 4_000, stopping: 5_000 }) : undefined,
        );

        expect(Math.max(0, ...startedLate(replayed))).toBeLessThanOrEqual(readingApps);
        expect(Math.max(0, ...listedLate(replayed))).toBeLessThanOrEqual(1_000 + readingApps);
        expect(yield* replayed.admits(0, true)).toEqual({ answered: undefined });
        expect(yield* replayed.admits(0, false)).toEqual({ refused: "ReadSkillsAlone" });
      }),
    {
      runs: 3,
      setup: skillListings,
      regressions: {
        "revoked while the first eight apps load": {
          count: 20,
          kept: false,
          change: "revoke",
          at: 600,
          millis: 1_000,
          stuck: false,
        },
        "revoked while quick apps take turns": {
          count: 24,
          kept: false,
          change: "revoke",
          at: 500,
          millis: 200,
          stuck: false,
        },
        "limited while the first eight apps load": {
          count: 20,
          kept: false,
          change: "allow my second account",
          at: 600,
          millis: 1_000,
          stuck: false,
        },
        "revoked while kept skills are read": {
          count: 40,
          kept: true,
          change: "revoke",
          at: 600,
          millis: 1_000,
          stuck: false,
        },
        "revoked as the list answers": {
          count: 60,
          kept: false,
          change: "revoke",
          at: 5_000,
          millis: 1_000,
          stuck: false,
        },
        "revoked while an app's own check hangs": {
          count: 3,
          kept: false,
          change: "revoke",
          at: 900,
          millis: 200,
          stuck: true,
        },
      },
    },
  ),
  "a-connection-check-ages-from-its-start": property(
    {
      count: between(16, 60),
      millis: Schema.Literals([200, 400]),
      checking: between(300, 900),
      after: between(1, 250),
    },
    ({ count, millis, checking, after }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const isCheck = (statement: string) => statement.includes("token check");
        const slow = { hangs: checking - roundTripMillis, stopping: roundTripMillis };
        const history = {
          apps: everyApp(count, () => "mine" as const),
          kept: true,
          slow: everyApp(count, (app) => ({ app, millis })),
          lists: [0],
        };
        const checks: Array<number> = [];
        yield* replay(listingHost, { ...history, changes: [] }, (statement, _position, now) => {
          if (!isCheck(statement)) return undefined;
          checks.push(now);
          return slow;
        });
        const [first] = checks;
        if (first === undefined) return;
        const replayed = yield* replay(
          listingHost,
          { ...history, changes: [{ kind: "revoke", app: 0, at: first + after }] },
          (statement) => (isCheck(statement) ? slow : undefined),
        );

        expect(Math.max(0, ...listedLate(replayed))).toBeLessThanOrEqual(1_000);
      }),
    {
      runs: 2,
      setup: skillListings,
      regressions: {
        "revoked just after a slow check began": {
          count: 60,
          millis: 200,
          checking: 850,
          after: 10,
        },
      },
    },
  ),
  "lists-share-loads-when-access-cannot-be-read": property(
    { count: between(1, 20), lists: between(2, 6), fault: Faults },
    ({ count, lists, fault }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const { answers, loads, statements } = yield* replay(
          listingHost,
          {
            apps: everyApp(count, () => "mine" as const),
            kept: false,
            slow: everyApp(count, (app) => ({ app, millis: 500 })),
            changes: [],
            lists: everyApp(lists, (list) => list * 20),
          },
          (statement) => (listReads["access to every app"](statement) ? faultOf(fault) : undefined),
        );

        expect(answers.map(({ skills }) => skills.length)).toEqual(answers.map(() => count));
        expect(loads.map(({ app }) => app).toSorted((a, b) => a - b)).toEqual(
          everyApp(count, (app) => app),
        );
        expect(statements.length).toBeLessThanOrEqual(6 * (count + lists));
      }),
    {
      runs: 1,
      setup: skillListings,
      regressions: {
        "six lists of twenty apps": { count: 20, lists: 6, fault: "fails" },
        "access hangs": { count: 10, lists: 3, fault: "hangs" },
      },
    },
  ),
  "a-refused-app-costs-the-others-nothing": property(
    {
      count: between(4, 8),
      refused: between(0, 3),
      kept: Schema.Boolean,
      promotedAt: Schema.Literals([500, 600, 700, 800]),
    },
    ({ count, refused, kept, promotedAt }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const promoted = yield* replay(listingHost, {
          apps: everyApp(2 * count, () => "mine" as const),
          kept: false,
          slow: everyApp(2 * count, (app) => ({ app, millis: 200 + 40 * (app % 3) })),
          changes: [{ kind: "become an admin", app: 0, at: promotedAt }],
          lists: [0],
        });
        expect(leftOut(promoted)).toEqual([]);
        expect(promoted.loads).toHaveLength(2 * count);

        const history = {
          apps: everyApp(count, () => "mine" as const),
          kept,
          slow: everyApp(count, (app) => ({ app, millis: 500 })),
          lists: [0],
        };
        const [all, others] = yield* Effect.forEach(
          [[], [{ kind: "withdraw" as const, app: refused, at: 600 }]],
          (changes) => replay(listingHost, { ...history, changes }),
        );

        expect(others?.answers[0]?.skills).toHaveLength(count - 1);
        expect(others?.statements.length).toBeLessThanOrEqual((all?.statements.length ?? 0) + 6);
      }),
    {
      runs: 2,
      setup: skillListings,
      regressions: {
        "a changed connection refuses only the apps about to run": {
          count: 6,
          refused: 0,
          kept: false,
          promotedAt: 600,
        },
      },
    },
  ),
  "a-changed-selection-shares-no-older-load": property(
    {
      change: Schema.Literals(["my account", "the team's account", "the permissions"]),
      failed: Schema.Boolean,
    },
    ({ change, failed }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const pinned = change === "the permissions";
        const host = yield* listingHost(
          [{ ...plain, mine: "many", team: "one", own: pinned ? [0, 1] : [0], shared: [0] }],
          { stored: true },
        );
        if (pinned) host.world.grant = { apps: [0], pinned: [0] };
        if (failed) host.world.fault = firstTimes(1, listReads["every app"], "fails");
        const { later } = yield* host.whileLoading({
          list: yield* host.connect,
          later: yield* host.connect,
          app: 0,
          from: "the app",
          change: pinned
            ? Effect.sync(() => {
                host.world.grant = { apps: [0], pinned: [1] };
              })
            : host.relink(0, change === "my account" ? "mine" : "team", 0, 1),
        });

        expect(later).toEqual([
          change === "the team's account"
            ? "app_0 run with acc_ben_1 acc_ada_0"
            : "app_0 run with acc_ben_0 acc_ada_1",
        ]);
      }),
    {
      runs: 1,
      setup: skillListings,
      regressions: {
        "my account": { change: "my account", failed: false },
        "the team's account": { change: "the team's account", failed: false },
        "the permissions": { change: "the permissions", failed: false },
        "my account, after the older list's shared read failed": {
          change: "my account",
          failed: true,
        },
      },
    },
  ),
  "slow-apps-delay-nobody": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 30 })),
      slow: Schema.Literals([1, 2]),
      millis: Schema.Literals([3_000, 7_000, 20_000]),
      lists: Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 5 })),
      apart: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_500 })),
    },
    ({ count, slow, millis, lists, apart }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const host = yield* listingHost(many(count, withAccount), { time: makeStepClock() });
        host.slowApps(slow, millis);
        const answers = yield* host.overlapping(lists, apart);

        for (const { skills, took } of answers) {
          expect(took).toBeLessThanOrEqual(5_000 + readingApps);
          expect(skills).toEqual(
            expect.arrayContaining(
              Array.from({ length: count - slow }, (_, index) =>
                expect.stringMatching(new RegExp(`^app_${index + slow} `)),
              ),
            ),
          );
        }
        expect(
          host.listings.map((span) => span.get("executor.skills.apps.still_loading")).toSorted(),
        ).toEqual(answers.map(({ skills }) => count - skills.length).toSorted());
        expect(host.listings.map((span) => span.get("executor.skills.apps"))).toEqual(
          answers.map(() => count),
        );
      }),
    {
      runs: 2,
      setup: skillListings,
      regressions: {
        "one app slower than any list waits": {
          count: 20,
          slow: 1,
          millis: 20_000,
          lists: 4,
          apart: 1_000,
        },
        "two apps slower than any list waits": {
          count: 5,
          slow: 2,
          millis: 20_000,
          lists: 3,
          apart: 0,
        },
      },
    },
  ),
  "a-burst-leaves-nothing-out": property(
    { kept: Schema.Boolean },
    ({ kept }, { setup: listingHost }) =>
      Effect.gen(function* () {
        const host = yield* listingHost(many(56, withAccount), { time: makeStepClock() });
        if (kept) yield* host.overlapping(1, 0);
        const answers = yield* host.overlapping(20, 50);

        expect(answers.map(({ skills }) => skills.length)).toEqual(answers.map(() => 56));
      }),
    { runs: 1, setup: skillListings, regressions: { "read from each app": { kept: false } } },
  ),
});
