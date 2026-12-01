import { expect, layer } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import { Effect, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { asPlainMember, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const manifest = (name: string) => ({
  path: "package.json",
  content: JSON.stringify({
    name,
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
});

const recheckApp = `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({
  name: "Cloud recheck key",
  label: "API key",
  hosts: ["api.example.com"],
  check: (account) => Effect.sleep("2 seconds").pipe(Effect.andThen(account.accessToken), Effect.as({})),
})

export const accounts = Accounts.declare({ user: { mail: Provider.many(Key), single: Key, spare: Key } })

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ ping: () => Effect.succeed("pong") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "cloud-recheck", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`;

const usesApp = (backgroundUser: string) => `
import { Accounts, Provider } from "apps"
import { Cron, Effect, Layer, Redacted, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({
  name: "Cloud uses key",
  label: "API key",
  hosts: ["api.example.com"],
  check: (account) => Effect.as(account.accessToken, {}),
})

export const accounts = Accounts.declare({ user: { key: Key } })

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => Effect.asVoid(event.account.accessToken),
})

const Background = ClusterCron.make({
  name: "background",
  cron: Cron.parseUnsafe("*/2 * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS used (at INTEGER)\`
    const rows = yield* sql<{ n: number }>\`SELECT count(*) AS n FROM used\`
    if ((rows[0]?.n ?? 0) > 0) return
    const account = yield* accounts.user.key.of(${JSON.stringify(backgroundUser)})
    yield* account.accessToken
    yield* sql\`INSERT INTO used VALUES (\${Date.now()})\`
  }).pipe(Effect.ignore)
})

const UseKey = Tool.make("use_key", { success: Schema.Number })
const Tools = Toolkit.make(UseKey)
const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({
    use_key: () =>
      Effect.gen(function*() {
        const account = yield* accounts.user.key.mine
        return Redacted.value(yield* account.accessToken).length
      }).pipe(Effect.orDie)
  }))),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "cloud-uses", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)

export const app = Layer.mergeAll(Mcp, Background)
`;

const PageAccounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          state: Schema.String,
          checking: Schema.Boolean,
          check: Schema.NullOr(Schema.Struct({ status: Schema.String })),
        }),
      ),
    }),
  ),
});
const Calls = Schema.Struct({
  calls: Schema.Array(Schema.Struct({ kind: Schema.String, name: Schema.NullOr(Schema.String) })),
});
const Uses = Schema.Struct({
  uses: Schema.Array(
    Schema.Struct({
      app: Schema.String,
      hostCaller: Schema.NullOr(Schema.String),
      hostCall: Schema.NullOr(Schema.String),
    }),
  ),
});
const windowMs = Number(process.env.EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS ?? "15000");

layer(HostedLive, { excludeTestServices: true })("Cloud account re-check and uses", (it) => {
  it.effect(scenarios.cloudAppsAccountsRecheck.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey, setAudience } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const owner = actors.owner,
          member = actors.admin;
        yield* asPlainMember(member);
        const app = yield* deploy(owner, `Cloud recheck ${randomUUID().slice(0, 8)}`, [
          { path: "index.ts", content: recheckApp },
          manifest("cloud-recheck"),
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        const work = yield* linkKey(owner, app.id, "mail", "cloud-work-key");
        const home = yield* linkKey(owner, app.id, "mail", "cloud-home-key");
        const single = yield* linkKey(owner, app.id, "single", "cloud-single-key");
        const theirs = yield* linkKey(member, app.id, "spare", "cloud-member-key");

        const pages = `/dashboard/api/apps-host/apps/${app.id}`;
        const open = (actor: Session, label: string) =>
          Effect.gen(function* () {
            const started = Date.now();
            const reply = yield* api.request(actor, "GET", `${pages}/accounts`);
            const elapsedMs = Date.now() - started;
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            const page = yield* body(PageAccounts, reply);
            yield* evidence.json(`${label}.json`, { elapsedMs, page });
            return { elapsedMs, links: page.accounts.flatMap((slot) => slot.links) };
          });
        const calls = Effect.map(
          Effect.flatMap(
            api.request(
              owner,
              "GET",
              `${prefix}/apps/${app.id}/records/calls?kind=internal&limit=200`,
            ),
            (reply) => body(Calls, reply),
          ),
          (page) => page.calls,
        );
        const checks = Effect.map(calls, (seen) => {
          const count = (slot: string) =>
            seen.filter((call) => call.name === `profile:${slot}`).length;
          return { mail: count("mail"), single: count("single"), spare: count("spare") };
        });
        const until = <A>(read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
          );

        const linkChecks = Effect.map(calls, (seen) => {
          const count = (slot: string) =>
            seen.filter((call) => call.name === `check:${slot}`).length;
          return { mail: count("mail"), single: count("single"), spare: count("spare") };
        });
        yield* until(linkChecks, (seen) => seen.mail >= 2 && seen.single >= 1 && seen.spare >= 1);
        yield* Effect.sleep("3 seconds");
        expect(yield* linkChecks, "each account was checked exactly once when linked").toEqual({
          mail: 2,
          single: 1,
          spare: 1,
        });
        const base = yield* checks;
        expect(base, "no check Executor ran itself before any panel opened").toEqual({
          mail: 0,
          single: 0,
          spare: 0,
        });
        yield* evidence.json("calls-after-linking.json", yield* calls);
        const fresh = yield* open(owner, "owner-panel-just-after-linking");
        expect(
          fresh.links
            .filter((link) => link.check === null || link.checking)
            .map((link) => link.account),
          "every account was checked when linked, and the panel re-checks none of them yet",
        ).toEqual([]);
        yield* Effect.sleep("3 seconds");
        expect(yield* checks, "opening the panel before the window ran no check").toEqual(base);
        const since = Effect.map(checks, (seen) => ({
          mail: seen.mail - base.mail,
          single: seen.single - base.single,
          spare: seen.spare - base.spare,
        }));

        yield* Effect.sleep(windowMs + 1_000);
        const byMember = yield* open(member, "member-panel-after-the-window");
        expect(
          byMember.links.filter((link) => link.checking).map((link) => link.account),
          "a member's panel re-checks only the account the member may check: their own",
        ).toEqual([theirs]);
        yield* until(since, (seen) => seen.spare === 1);
        expect(
          yield* since,
          "a member's panel never runs a check for the owner's accounts",
        ).toEqual({ mail: 0, single: 0, spare: 1 });

        const [first, second] = yield* Effect.all(
          [open(owner, "owner-panel-once"), open(owner, "owner-panel-twice")],
          { concurrency: 2 },
        );
        for (const opened of [first, second])
          expect(opened.elapsedMs, "the panel does not wait for the 2 s checks").toBeLessThan(
            3_000,
          );
        expect(
          [...first.links, ...second.links]
            .filter((link) => link.checking)
            .map((link) => link.account)
            .sort(),
          "each of the owner's stale accounts is re-checked by exactly one of two panels opened together",
        ).toEqual([work, home, single].sort());
        const pressed = yield* api.request(owner, "POST", `${pages}/accounts/single/check`, {
          account: single,
        });
        expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
        expect(pressed.body).toMatchObject({ status: "ok" });

        yield* until(since, (seen) => seen.mail >= 2 && seen.single >= 1);
        yield* Effect.sleep("5 seconds");
        const final = yield* since;
        yield* evidence.json("checks-per-slot.json", { base, final, work, home, single, theirs });
        yield* evidence.json("calls-at-the-end.json", yield* calls);
        expect(final.mail, "each of the two mail accounts was re-checked exactly once").toBe(2);
        expect(final.spare, "the member's account was checked once, by their own panel").toBe(1);
        expect(
          [1, 2],
          "the account whose Check was pressed during its re-check ran at most one extra check (the named limit: sharing is per isolate)",
        ).toContain(final.single);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsAccountsUses.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, linkKey, setAudience, agent, userOf } =
          yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const owner = actors.owner;
        const ownerId = (yield* userOf(owner)).id;
        const suffix = randomUUID().slice(0, 8);
        const app = yield* deploy(owner, `Cloud uses ${suffix}`, [
          { path: "index.ts", content: usesApp(ownerId) },
          manifest("cloud-uses"),
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        const account = yield* linkKey(owner, app.id, "key", `cloud-uses-${suffix}`);
        const checked = yield* api.request(
          owner,
          "POST",
          `/dashboard/api/apps-host/apps/${app.id}/accounts/key/check`,
          { account },
        );
        expect(checked.status, JSON.stringify(checked.body)).toBe(200);
        const { tool } = yield* agent(owner, "owner");
        yield* tool(
          "Use the key in a tool call",
          "call",
          { calls: { path: `tools[${JSON.stringify(app.slug)}].use_key`, input: {} } },
          Schema.Unknown,
        );

        const other = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
            name: `Uses isolation ${suffix}`,
            slug: `uses-isolation-${suffix}`,
            keepCurrentActiveOrganization: true,
          }),
        );
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
        );
        const bPrefix = `/api/organizations/${other.id}`;
        const bDeployed = yield* api.request(actors.member, "POST", `${bPrefix}/apps/deploy`, {
          name: `B uses ${suffix}`,
          files: [{ path: "index.ts", content: usesApp("nobody") }, manifest("cloud-uses-b")],
        });
        expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
        const bApp = yield* body(Schema.Struct({ id: Schema.String }), bDeployed);
        const bConnection = yield* body(
          Schema.Struct({ connection: Schema.String }),
          yield* api.request(
            actors.member,
            "POST",
            `/dashboard/api/apps-host/apps/${bApp.id}/accounts/key/connections`,
          ),
        );
        const bLinked = yield* api.request(
          actors.member,
          "POST",
          `${bPrefix}/connections/${bConnection.connection}/submit`,
          { method: "key", label: "B key", fields: { api_key: `b-uses-${suffix}` } },
        );
        expect(bLinked.status, JSON.stringify(bLinked.body)).toBe(200);
        const bAccount = (yield* body(Schema.Struct({ id: Schema.String }), bLinked)).id;

        const usesOf = (actor: Session, id: string) =>
          api.request(actor, "GET", `/dashboard/api/apps-host/accounts/${id}/uses`);
        const calls = (uses: typeof Uses.Type) =>
          uses.uses
            .filter((use) => use.app === app.id)
            .map(
              (use) =>
                `${use.hostCaller === null ? "-" : use.hostCaller === ownerId ? "owner" : use.hostCaller} ${use.hostCall ?? "-"}`,
            )
            .sort();
        const recorded = yield* Effect.flatMap(usesOf(owner, account), (reply) =>
          body(Uses, reply),
        ).pipe(
          Effect.flatMap((uses) =>
            calls(uses).length >= 4 ? Effect.succeed(uses) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        yield* evidence.json("account-uses.json", recorded);
        expect(calls(recorded)).toEqual([
          "- hook:linked:key",
          "- outside any call",
          "- profile:key",
          "owner tool:use_key",
        ]);
        expect(
          recorded.uses.map((use) => use.app),
          "organisation A's uses list only A's app",
        ).not.toContain(bApp.id);

        const bOwn = yield* Effect.flatMap(usesOf(actors.member, bAccount), (reply) =>
          body(Uses, reply),
        ).pipe(
          Effect.flatMap((uses) =>
            uses.uses.length >= 1 ? Effect.succeed(uses) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
        expect(bOwn.uses.every((use) => use.app === bApp.id)).toBe(true);
        const crossed = yield* usesOf(owner, bAccount);
        yield* evidence.json("uses-across-organisations.json", {
          status: crossed.status,
          body: crossed.body,
        });
        expect([403, 404], JSON.stringify(crossed.body)).toContain(crossed.status);
        expect(JSON.stringify(crossed.body)).not.toContain(bApp.id);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
