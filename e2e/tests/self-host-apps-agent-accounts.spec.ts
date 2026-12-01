import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { body, type Session } from "../support/api.ts";
import { appLinksFixture, keyProvider } from "../support/app-links.ts";
import { agentAccountsApp } from "../support/agent-accounts-app.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { Browser } from "../support/browser.ts";
import { openPrivateApp } from "../support/app-pages.ts";
import { consentTo } from "../support/mcp-connections.ts";
import { Target } from "../support/platform.ts";
import { legacyStorage } from "../support/legacy-storage.ts";
import { serverControl } from "../support/server-control.ts";

const Executed = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
});
const Failed = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({
      message: Schema.String,
      response: Schema.Struct({ code: Schema.String, status: Schema.Number }),
    }),
  }),
});
const Connection = Schema.Struct({ id: Schema.String, url: Schema.String });
const Completed = Schema.Struct({
  state: Schema.Struct({
    status: Schema.Literal("completed"),
    account: Schema.Struct({ id: Schema.String }),
  }),
});
const Linked = Schema.Struct({
  requirement: Schema.String,
  account: Schema.Struct({ id: Schema.String }),
  check: Schema.optionalKey(Schema.Struct({ kind: Schema.String, message: Schema.String })),
});
const Unlinked = Schema.Struct({ requirement: Schema.String, account: Schema.String });
const Events = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({
      value: Schema.Array(Schema.Struct({ kind: Schema.String, who: Schema.String })),
    }),
  }),
});
const Refusal = Schema.Struct({ _tag: Schema.String });
const todaysUserAccount = `import { defineApp, defineProvider, secrets, object, string, router } from "apps";
const mail = ${keyProvider("Agent accounts today's mail fixture")};
export default defineApp({ user: { accounts: { mail } } }, async () => ({ tools: router({}) }));`;
const todaysAppAccount = `import { defineApp, defineProvider, secrets, object, string, router } from "apps";
const shared = ${keyProvider("Agent accounts today's team fixture")};
export default defineApp({ app: { accounts: { shared } } }, async () => ({ tools: router({}) }));`;

const agentTools = (
  asActor: {
    readonly tool: <A>(
      step: string,
      name: string,
      args: unknown,
      schema: Schema.Codec<A>,
    ) => Effect.Effect<A, unknown>;
  },
  organization: string,
  app: string,
) => {
  const at = (extra: Record<string, string> = {}) =>
    JSON.stringify({ path: { organization, app, ...extra } });
  const execute = <A>(step: string, code: string, schema: Schema.Codec<A>) =>
    Effect.flatMap(asActor.tool(step, "execute", { code }, Executed), (done) =>
      Schema.decodeUnknownEffect(schema)(done.execution.value),
    );
  const failing = (step: string, code: string) =>
    Effect.map(asActor.tool(step, "execute", { code }, Failed), (done) => done.execution.error);
  return { at, execute, failing };
};
const Links = Schema.Array(
  Schema.Struct({
    requirement: Schema.String,
    account: Schema.Struct({ id: Schema.String }),
    signIn: Schema.Struct({ state: Schema.String }),
  }),
);
const Requirement = Schema.Struct({
  requirement: Schema.String,
  scope: Schema.String,
  cardinality: Schema.String,
  accounts: Schema.Array(
    Schema.Struct({ account: Schema.Struct({ id: Schema.String }), linked: Schema.Boolean }),
  ),
});

layer(HostedLive, { excludeTestServices: true })("Self-host agent account tools", (it) => {
  it.effect(scenarios.selfHostAppsAgentAccountsList.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, organization, deploy, linkKey, agent } = yield* selfHostAppsHostSetup;
        const owner = actors.owner;
        const app = yield* deploy(
          owner,
          `Agent accounts ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-accounts"),
        );
        const mine = yield* linkKey(owner, app.id, "key", `agent-key-${randomUUID()}`);
        const team = yield* linkKey(owner, app.id, "shared", `agent-team-${randomUUID()}`);

        const asOwner = yield* agent(owner, "owner");
        const at = (requirement?: string) =>
          JSON.stringify({
            path: {
              organization,
              app: app.id,
              ...(requirement === undefined ? {} : { requirement }),
            },
          });
        const execute = <A>(step: string, code: string, schema: Schema.Codec<A>) =>
          Effect.flatMap(asOwner.tool(step, "execute", { code }, Executed), (done) =>
            Schema.decodeUnknownEffect(schema)(done.execution.value),
          );
        const pairs = (links: typeof Links.Type) =>
          links.map((link) => [link.requirement, link.account.id, link.signIn.state]);

        expect(
          pairs(
            yield* execute(
              "List the user links",
              `return await tools.executor.appAccounts.userList(${at()});`,
              Links,
            ),
          ),
          "today's tool lists the caller's own link to the new-format app",
        ).toEqual([["key", mine, "saved"]]);
        expect(
          pairs(
            yield* execute(
              "List the app links",
              `return await tools.executor.appAccounts.appList(${at()});`,
              Links,
            ),
          ),
          "and the app's own link",
        ).toEqual([["shared", team, "saved"]]);

        const userKey = yield* execute(
          "Read the user requirement",
          `return await tools.executor.appAccounts.userGet(${at("key")});`,
          Requirement,
        );
        expect(userKey).toMatchObject({ requirement: "key", scope: "user", cardinality: "one" });
        expect(
          userKey.accounts.filter((entry) => entry.linked).map((entry) => entry.account.id),
        ).toEqual([mine]);
        const shared = yield* execute(
          "Read the app requirement",
          `return await tools.executor.appAccounts.appGet(${at("shared")});`,
          Requirement,
        );
        expect(shared).toMatchObject({ requirement: "shared", scope: "app", cardinality: "one" });
        expect(
          shared.accounts.filter((entry) => entry.linked).map((entry) => entry.account.id),
        ).toEqual([team]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsConnect.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, organization, deploy, linkKey, agent, submitKey, userOf } =
          yield* selfHostAppsHostSetup;
        const owner = actors.owner;
        const ownerId = (yield* userOf(owner)).id;
        const app = yield* deploy(
          owner,
          `Agent connect ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-connect", true),
        );
        const asOwner = yield* agent(owner, "owner");
        const { at, execute } = agentTools(asOwner, organization, app.id);
        const listed = (step: string, scope: "user" | "app") =>
          Effect.map(
            execute(
              step,
              `return await tools.executor.appAccounts.${scope}List(${at()});`,
              Schema.Array(Linked),
            ),
            (links) => links.map((link) => [link.requirement, link.account.id]),
          );

        const started = yield* execute(
          "Ask for a connection link",
          `return await tools.executor.appAccounts.userConnect({ ...${at({ requirement: "key" })}, body: {} });`,
          Connection,
        );
        expect(started.url, "the link is the connection's own page").toContain(
          `/connections/${started.id}`,
        );
        const submitted = yield* submitKey(owner, started.id, `good-${randomUUID()}`);
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const completed = yield* execute(
          "Read the completed connection",
          `return await tools.executor.accounts.connection({ path: ${JSON.stringify({ organization, connection: started.id })} });`,
          Completed,
        );
        const mine = completed.state.account.id;
        expect(yield* listed("List the linked account", "user")).toEqual([["key", mine]]);

        const team = yield* linkKey(owner, app.id, "shared", `team-${randomUUID()}`);
        expect(yield* listed("List the app's account", "app")).toEqual([["shared", team]]);

        expect(
          yield* execute(
            "Unlink the user account",
            `return await tools.executor.appAccounts.userUnlink(${at({ requirement: "key", account: mine })});`,
            Unlinked,
          ),
        ).toEqual({ requirement: "key", account: mine });
        expect(
          yield* execute(
            "Unlink the app account",
            `return await tools.executor.appAccounts.appUnlink(${at({ requirement: "shared", account: team })});`,
            Unlinked,
          ),
        ).toEqual({ requirement: "shared", account: team });
        expect(yield* listed("List after the unlinks", "user")).toEqual([]);
        expect(yield* listed("List the app's after the unlinks", "app")).toEqual([]);

        const tool = `tools[${JSON.stringify(app.slug)}].events`;
        const hooks = asOwner
          .tool("Read the app's hook events", "call", { calls: { path: tool, input: {} } }, Events)
          .pipe(
            Effect.map((called) =>
              called.execution.value.value
                .filter((event) => event.kind === "unlink")
                .map((event) => event.who)
                .sort(),
            ),
            Effect.flatMap((unlinks) =>
              unlinks.length < 2
                ? Effect.fail("unlink hooks pending" as const)
                : Effect.succeed(unlinks),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
        expect(yield* hooks, "each unlink ran the app's unlink hook").toEqual(
          ["app", ownerId].sort(),
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsLinkChecked.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, organization, deploy, linkKey, agent } = yield* selfHostAppsHostSetup;
        const owner = actors.owner;
        const plain = yield* deploy(
          owner,
          `Agent plain ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-plain"),
        );
        const app = yield* deploy(
          owner,
          `Agent checked ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-checked", true),
        );
        const badKey = `bad-${randomUUID()}`;
        const bad = yield* linkKey(owner, plain.id, "key", badKey);
        const slow = yield* linkKey(owner, plain.id, "key", `slow-${randomUUID()}`);
        const good = yield* linkKey(owner, plain.id, "key", `good-${randomUUID()}`);

        const asOwner = yield* agent(owner, "owner");
        const { at, execute, failing } = agentTools(asOwner, organization, app.id);
        const link = (account: string) =>
          `return await tools.executor.appAccounts.userLink(${at({ requirement: "key", account })});`;
        const listed = Effect.map(
          execute(
            "List the user links",
            `return await tools.executor.appAccounts.userList(${at()});`,
            Schema.Array(Linked),
          ),
          (links) => links.map((item) => item.account.id),
        );

        const refused = yield* failing("Link the saved bad key", link(bad));
        expect(refused.response).toEqual({ code: "AccountCheckRefused", status: 422 });
        expect(refused.message, "the answer carries the app's own message").toContain(
          "The service refused",
        );
        expect(refused.message, "with the credential's value replaced").not.toContain(badKey);
        expect(yield* listed, "nothing is linked").toEqual([]);
        const fromPanel = yield* api.request(
          owner,
          "PUT",
          `/dashboard/api/apps-host/apps/${app.id}/accounts/key/link`,
          { account: bad },
        );
        expect(fromPanel.status, JSON.stringify(fromPanel.body)).toBe(422);
        expect((yield* body(Refusal, fromPanel))._tag, "the panel's link refuses alike").toBe(
          "AccountCheckRefused",
        );
        expect(yield* listed).toEqual([]);

        const warned = yield* execute("Link the saved busy key", link(slow), Linked);
        expect(warned.account.id).toBe(slow);
        expect(warned.check?.kind, "a kind that does not refuse links with its warning").toBe(
          "rate_limited",
        );
        const passed = yield* execute("Link the saved good key", link(good), Linked);
        expect(passed.account.id).toBe(good);
        expect(passed.check).toBeUndefined();
        expect(yield* listed).toEqual([good]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsUseOnly.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey, setAudience } = yield* selfHostAppsHostSetup;
        const today = yield* appLinksFixture([{ path: "index.ts", content: todaysAppAccount }]);
        const app = yield* deploy(
          actors.owner,
          `Agent use-only ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-use-only"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const member = actors.member;
        const own = yield* linkKey(member, app.id, "key", `member-${randomUUID()}`);
        const team = yield* linkKey(actors.owner, app.id, "shared", `team-${randomUUID()}`);
        const todaysTeam = yield* today.connect(actors.owner, "app", "shared", "today-team");
        const answers = (actor: Session, appPath: string, account: string, ownAccount: string) =>
          Effect.forEach(
            [
              ["GET", `${appPath}/accounts/app/shared`],
              ["PUT", `${appPath}/accounts/app/shared/${ownAccount}`],
              ["DELETE", `${appPath}/accounts/app/shared/${account}`],
              ["POST", `${appPath}/accounts/app/shared/connections`],
            ] as const,
            ([method, path]) =>
              Effect.flatMap(
                api.request(actor, method, path, method === "POST" ? {} : undefined),
                (answer) =>
                  Effect.map(
                    Schema.decodeUnknownEffect(
                      Schema.Struct({ _tag: Schema.optional(Schema.String) }),
                    )(answer.body),
                    (read) => `${method} ${answer.status} ${read._tag ?? ""}`,
                  ),
              ),
          );
        const todays = yield* answers(member, today.path, todaysTeam, own);
        const newFormat = yield* answers(member, `${prefix}/apps/${app.id}`, team, own);
        expect(todays, "today's app refuses the use-only member its app account").toEqual([
          "GET 403 OrganizationForbidden",
          "PUT 403 OrganizationForbidden",
          "DELETE 403 OrganizationForbidden",
          "POST 403 OrganizationForbidden",
        ]);
        expect(newFormat, "and a new-format app refuses them exactly so").toEqual(todays);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsStillUsable.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey, setAudience, userOf } =
          yield* selfHostAppsHostSetup;
        const today = yield* appLinksFixture([{ path: "index.ts", content: todaysUserAccount }]);
        const app = yield* deploy(
          actors.owner,
          `Agent still usable ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-still-usable"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const member = actors.member;
        const own = yield* linkKey(member, app.id, "key", `member-${randomUUID()}`);
        const todays = yield* today.connect(member, "user", "mail", "member-today-mail");
        const Listed = Schema.Array(
          Schema.Struct({ account: Schema.Struct({ id: Schema.String }) }),
        );
        const listed = Effect.gen(function* () {
          const read = (path: string) =>
            Effect.flatMap(api.request(member, "GET", path), (response) =>
              Effect.map(body(Listed, response), (links) => links.map((link) => link.account.id)),
            );
          return {
            newFormat: yield* read(`${prefix}/apps/${app.id}/accounts/user`),
            today: yield* read(`${today.path}/accounts/user`),
          };
        });
        expect(yield* listed, "each lists the member's own link").toEqual({
          newFormat: [own],
          today: [todays],
        });
        const ownerId = (yield* userOf(actors.owner)).id;
        yield* Effect.addFinalizer(() => serverControl("start").pipe(Effect.orDie));
        yield* legacyStorage([
          {
            sql: `UPDATE hosted_account_access SET personal_user_id = $1
              WHERE account_id = ANY($2::text[])`,
            params: [ownerId, `{${[own, todays].join(",")}}`],
          },
        ]);
        yield* serverControl("start");
        expect(
          yield* listed,
          "an account the member can no longer use is listed for neither, as today's filter has it",
        ).toEqual({ newFormat: [], today: [] });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsPin.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey, setAudience, agent } =
          yield* selfHostAppsHostSetup;
        const member = actors.member;
        const fingerprint = (value: string) =>
          createHash("sha256").update(value).digest("hex").slice(0, 16);
        const plain = yield* deploy(
          actors.owner,
          `Agent pin plain ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-pin-plain"),
        );
        const app = yield* deploy(
          actors.owner,
          `Agent pin ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-pin"),
        );
        yield* setAudience(plain.id, { kind: "everyone" });
        yield* setAudience(app.id, { kind: "everyone" });
        const firstKey = `first-${randomUUID()}`,
          secondKey = `second-${randomUUID()}`;
        yield* linkKey(member, app.id, "key", firstKey);
        const second = yield* linkKey(member, plain.id, "key", secondKey);
        const theirs = yield* linkKey(actors.admin, plain.id, "key", `admin-${randomUUID()}`);
        const asMember = yield* agent(member, "member");
        const mine = Effect.map(
          asMember.tool(
            "Which key the member's calls use",
            "call",
            { calls: { path: `tools[${JSON.stringify(app.slug)}].mine`, input: {} } },
            Schema.Struct({
              execution: Schema.Struct({
                ok: Schema.Literal(true),
                value: Schema.Struct({ value: Schema.String }),
              }),
            }),
          ),
          (called) => called.execution.value.value,
        );
        expect(yield* mine, "the member's own link").toBe(fingerprint(firstKey));

        const connect = (appId: string, account: string) =>
          api.request(member, "POST", `${prefix}/mcp-connections`, {
            id: randomUUID(),
            name: `Pin ${randomUUID().slice(0, 6)}`,
            apps: [
              { app: appId, runsAs: [{ kind: "account", id: account }], tools: { kind: "all" } },
            ],
          });
        const pinned = yield* connect(app.id, second);
        expect(pinned.status, JSON.stringify(pinned.body)).toBe(200);
        const Listed = Schema.Array(
          Schema.Struct({ account: Schema.Struct({ id: Schema.String }) }),
        );
        expect(
          (yield* body(
            Listed,
            yield* api.request(member, "GET", `${prefix}/apps/${app.id}/accounts/user`),
          )).map((link) => link.account.id),
          "the pin links the account for the member, as today's pin does",
        ).toEqual([second]);
        expect(yield* mine, "and the member's calls use exactly the pinned account").toBe(
          fingerprint(secondKey),
        );

        const today = yield* appLinksFixture([{ path: "index.ts", content: todaysUserAccount }]);
        yield* today.connect(member, "user", "mail", "member-today-mail");
        const todaysTheirs = yield* today.connect(actors.admin, "user", "mail", "admin-today-mail");
        const refusal = (response: { readonly status: number; readonly body: unknown }) =>
          Effect.map(
            Schema.decodeUnknownEffect(
              Schema.Struct({ _tag: Schema.String, reason: Schema.optional(Schema.String) }),
            )(response.body),
            (read) => `${response.status} ${read._tag} ${read.reason ?? ""}`,
          );
        const todays = yield* refusal(yield* connect(today.app.id, todaysTheirs));
        expect(todays, "today's app refuses a pin to an account the member may not use").toMatch(
          /^4\d\d /u,
        );
        expect(
          yield* refusal(yield* connect(app.id, theirs)),
          "and a new-format app refuses it exactly so",
        ).toBe(todays);
        expect(yield* mine, "the refused pin changed nothing").toBe(fingerprint(secondKey));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAgentAccountsPinHeld.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey, agent } = yield* selfHostAppsHostSetup;
        const browser = yield* Browser,
          mcp = yield* McpClient,
          target = yield* Target;
        const owner = actors.owner;
        const fingerprint = (value: string) =>
          createHash("sha256").update(value).digest("hex").slice(0, 16);
        const plain = yield* deploy(
          owner,
          `Agent held plain ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-held-plain"),
        );
        const app = yield* deploy(
          owner,
          `Agent held ${randomUUID().slice(0, 8)}`,
          agentAccountsApp("agent-held"),
        );
        const secondKey = `second-${randomUUID()}`,
          thirdKey = `third-${randomUUID()}`;
        yield* linkKey(owner, app.id, "key", `first-${randomUUID()}`);
        const second = yield* linkKey(owner, plain.id, "key", secondKey);
        const Mine = Schema.Struct({
          execution: Schema.Struct({
            ok: Schema.Literal(true),
            value: Schema.Struct({ value: Schema.String }),
          }),
        });
        const mineOf = (who: { readonly tool: typeof unpinned.tool }, step: string) =>
          Effect.map(
            who.tool(
              step,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].mine`, input: {} } },
              Mine,
            ),
            (called) => called.execution.value.value,
          );
        const unpinned = yield* agent(owner, "owner");

        const created = yield* api.request(owner, "POST", `${prefix}/mcp-connections`, {
          id: randomUUID(),
          name: `Held pin ${randomUUID().slice(0, 6)}`,
          apps: [
            { app: app.id, runsAs: [{ kind: "account", id: second }], tools: { kind: "all" } },
          ],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const connection = yield* body(
          Schema.Struct({ id: Schema.String, url: Schema.String }),
          created,
        );
        const consent = yield* consentTo(owner, connection.url);
        expect(consent.status, JSON.stringify(consent)).toBe(200);
        const client = yield* mcp.connect(yield* consent.tokens, "pinned", {
          connection: connection.id,
        });
        const pinnedMine = Effect.flatMap(
          client.use("Which key the pinned connection's call uses", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].mine`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
          ),
          (result) => Effect.succeed(JSON.stringify(result.structuredContent ?? result.content)),
        );
        expect(yield* pinnedMine, "the connection's call uses the pinned account").toContain(
          fingerprint(secondKey),
        );
        const uses = yield* body(
          Schema.Struct({
            uses: Schema.Array(
              Schema.Struct({
                app: Schema.String,
                hostCaller: Schema.NullOr(Schema.String),
                pinnedBy: Schema.NullOr(Schema.String),
              }),
            ),
          }),
          yield* api.request(owner, "GET", `/dashboard/api/apps-host/accounts/${second}/uses`),
        );
        const pinnedUse = uses.uses.find((use) => use.app === app.id && use.pinnedBy !== null);
        expect(pinnedUse, "the uses record says the connection pinned the account").toBeDefined();
        expect(pinnedUse?.hostCaller, "and who called").not.toBeNull();

        const Listed = Schema.Array(
          Schema.Struct({ account: Schema.Struct({ id: Schema.String }) }),
        );
        const listed = Effect.flatMap(
          api.request(owner, "GET", `${prefix}/apps/${app.id}/accounts/user`),
          (response) =>
            Effect.map(body(Listed, response), (links) => links.map((link) => link.account.id)),
        );
        const third = yield* linkKey(owner, app.id, "key", thirdKey);
        expect(yield* mineOf(unpinned, "An unpinned call after the re-link")).toBe(
          fingerprint(thirdKey),
        );
        const held = yield* pinnedMine;
        expect(held, "the pinned connection never falls back to the new link").not.toContain(
          fingerprint(thirdKey),
        );
        expect(held, "it answers that the pinned account is not linked").toContain("error:");
        expect(yield* listed, "the member's own list shows the new link").toEqual([third]);

        yield* browser.login(owner);
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        yield* openPrivateApp(`http://${host}/mine`);
        const cookie = (yield* browser.use("Read the app session", (page) =>
          page.context().cookies(`http://${host}`),
        ))
          .filter((item) => item.name.endsWith("executor_app"))
          .map((item) => `${item.name}=${item.value}`)
          .join("; ");
        const forged = yield* appAddress(target.metadata.origin, host, "/mine", {
          cookie,
          "x-executor-pins": JSON.stringify({ by: "forged", accounts: [second] }),
        });
        expect(forged.status, forged.text).toBe(200);
        expect(forged.text, "a pin sent from outside is ignored").toBe(fingerprint(thirdKey));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
