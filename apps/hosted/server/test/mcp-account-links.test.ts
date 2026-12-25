import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  account,
  appId,
  appListDatabase,
  appListHost,
  outcome,
  outsideAccounts,
  tool,
  type AppShape,
} from "../testing/mcp-app-list.ts";
import declarations from "./mcp-account-links.verifies.ts";

const accounts = [
  account("ada", 0),
  account("ada", 1),
  account("ben", 0),
  account("ben", 1),
  ...outsideAccounts.map(({ id }) => id),
];
const Slot = Schema.Literals(["none", "one", "many", "many"]);
const App = Schema.Struct({ mine: Slot, team: Slot, swapped: Schema.Boolean });
const Apps = Schema.Array(App).check(Schema.isBetweenLength(1, 4));
const Link = Schema.Struct({
  app: Schema.Literals([0, 1, 2, 3]),
  slot: Schema.Literals(["mine", "team"]),
  subject: Schema.NullOr(Schema.Literals(["ada", "ada", "ben"])),
  account: Schema.Literals(accounts),
});
const Links = Schema.Array(Link).check(Schema.isBetweenLength(0, 16));
const people = ["ada", "ben"] as const;
const grants = ["everything", "even apps", "one account", "an account each"] as const;

const deployed = (version: typeof App.Type): AppShape => ({
  versions: [version, version],
  format: "today",
  audience: "everyone",
  own: 0,
  shared: 0,
});
const both = { mine: "many", team: "many", swapped: false } as const;
const everyLink = ([0, 1] as const).flatMap((app) =>
  (["ada", "ben", null] as const).flatMap((subject) =>
    accounts.map((account) => ({ app, slot: "mine" as const, subject, account })),
  ),
);
const linked = Effect.fn(function* (
  apps: ReadonlyArray<typeof App.Type>,
  links: ReadonlyArray<typeof Link.Type>,
) {
  const host = yield* appListHost(apps.map(deployed));
  for (const link of links) if (link.app < apps.length) yield* host.link(link);
  return host;
});
const readsLinks = (statement: string) => statement.includes("hosted_app_account_links");
const readsAccess = (statement: string) => statement.includes("hosted_app_access");

tests(declarations, {
  "lists-the-accounts-a-separate-read-would": property(
    { apps: Apps, links: Links },
    ({ apps, links }) =>
      Effect.gen(function* () {
        const host = yield* linked(apps, links);
        for (const grant of grants)
          for (const person of people) {
            const request = yield* host.request(grant, undefined, person);
            for (const { id } of yield* request.listApps())
              expect(
                yield* outcome(request.listAccounts({ app: id })),
                `${person}, ${grant}, ${id}`,
              ).toEqual({ answered: yield* host.accountsAlone(grant, id, person) });
          }
      }).pipe(Effect.provide(appListDatabase)),
    {
      runs: 3,
      regressions: { "every owner under every subject": { apps: [both, both], links: everyLink } },
    },
  ),
  "a-limited-grant-never-shows-another-account": property(
    { apps: Apps, links: Links },
    ({ apps, links }) =>
      Effect.gen(function* () {
        const callers = [
          { grant: "everything", person: "ada" },
          { grant: "one account", person: "ada" },
          { grant: "everything", person: "ben" },
        ] as const;
        const host = yield* linked([both, both, ...apps].slice(0, 4), [...everyLink, ...links]);
        const { readsOf, waitTogether } = yield* host.sharedReadsOf(callers);
        const asked = [
          ...callers.map((caller, index) => ({ ...caller, reads: readsOf[index] })),
          ...callers.map((caller, index) => ({ ...caller, reads: readsOf[index] })),
          { grant: "one account", person: "ada", reads: readsOf[0] } as const,
        ];
        const requests = yield* Effect.forEach(asked, ({ grant, person, reads }) =>
          Effect.gen(function* () {
            const request = yield* host.request(grant, reads, person);
            return { request, apps: (yield* request.listApps()).map(({ id }) => id) };
          }),
        );
        const answers = yield* waitTogether(
          requests.map(({ request, apps }) =>
            host.recorded(Effect.forEach(apps, (app) => request.listAccounts({ app }))),
          ),
        );
        for (const [index, { grant, person }] of asked.entries()) {
          const answer = answers[index]?.value;
          expect(answer).toEqual(
            yield* Effect.forEach(requests[index]?.apps ?? [], (app) =>
              host.accountsAlone(grant, app, person),
            ),
          );
          const shown = JSON.stringify(answer).match(/acc_\w+/gu) ?? [];
          const allowed =
            grant === "one account"
              ? [account("ada", 0)]
              : [account(person, 0), account(person, 1)];
          expect([...new Set(shown)].toSorted()).toEqual(allowed);
        }
        expect(
          answers.map(({ statements }) => statements.filter(readsLinks).length),
          "each caller reads once, and only its own requests share the answer",
        ).toEqual([1, 1, 1, 0, 0, 0, 0]);
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 2 },
  ),
  "a-call-uses-only-accounts-still-linked": property(
    {},
    () =>
      Effect.gen(function* () {
        const [alone, several] = [0, 1] as const;
        const link = (app: typeof alone | typeof several, index: number) => ({
          app,
          slot: "mine" as const,
          subject: "ada" as const,
          account: account("ada", index),
        });
        const host = yield* linked(
          [
            { mine: "one", team: "none", swapped: false },
            { mine: "many", team: "none", swapped: false },
          ],
          [link(alone, 0), link(several, 0), link(several, 1)],
        );
        const request = yield* host.request("everything");
        const call = (app: number) =>
          outcome(request.callTool({ app: appId(app), tool, input: {}, accounts: { app: {} } }));
        const used = (...indexes: ReadonlyArray<number>) => ({
          app: {},
          user: { mine: indexes.map((index) => account("ada", index)) },
        });
        for (const app of [alone, several])
          expect(JSON.stringify(yield* request.listAccounts({ app: appId(app) }))).toContain(
            account("ada", 0),
          );
        for (const app of [alone, several])
          expect(yield* call(app)).toMatchObject({ answered: { status: "completed" } });
        expect(host.calledWith.splice(0)).toEqual([used(0), used(0, 1)]);

        for (const app of [alone, several]) yield* host.unlink(link(app, 0));
        expect(yield* call(alone)).toMatchObject({ refused: { _tag: "AccountRequired" } });
        expect(host.calledWith).toEqual([]);
        expect(yield* call(several)).toMatchObject({ answered: { status: "completed" } });
        expect(host.calledWith).toEqual([used(1)]);
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 1 },
  ),
  "accounts-are-listed-when-access-cannot-be-shared": property(
    { apps: Apps, links: Links },
    ({ apps, links }) =>
      Effect.gen(function* () {
        const host = yield* linked([both, ...apps].slice(0, 4), [...everyLink, ...links]);
        const asked = yield* Effect.forEach(grants, (grant) =>
          Effect.gen(function* () {
            const request = yield* host.request(grant);
            const listed = (yield* request.listApps()).map(({ id }) => id);
            const expected = yield* Effect.forEach(listed, (app) => host.accountsAlone(grant, app));
            return { grant, request, listed, expected };
          }),
        );
        const late = yield* host.request("everything");
        yield* late.listApps();
        yield* host.linkUnreadableAccount(0);
        for (const { grant, request, listed, expected } of asked) {
          const { value, statements } = yield* host.recorded(
            Effect.forEach(listed, (app) => request.listAccounts({ app })),
          );
          expect(value, grant).toEqual(expected);
          expect(JSON.stringify(value), grant).toContain(account("ada", 0));
          const reads = statements.filter(readsLinks);
          expect(reads.map(readsAccess), "the combined read, then the links alone").toEqual([
            true,
            false,
          ]);
        }
        yield* host.makePrivate(0);
        expect(yield* outcome(late.listAccounts({ app: appId(0) }))).toMatchObject({
          refused: { _tag: "OrganizationForbidden" },
        });
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 2 },
  ),
  "a-search-reads-links-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* linked([both, both], everyLink);
        const mcp = yield* host.mcp("everything");
        for (const [name, args] of [
          ["search", { query: "notes" }],
          ["execute", { code: 'return await tools.search({ query: "notes" })' }],
        ] as const) {
          const { value, statements } = yield* host.recorded(
            mcp.send("tools/call", { name, arguments: args }),
          );
          expect(value, name).toMatchObject({ structuredContent: { unavailableApps: [] } });
          expect(statements.filter(readsLinks), name).toHaveLength(1);
        }
      }).pipe(Effect.provide(appListDatabase)),
    { runs: 1 },
  ),
});
