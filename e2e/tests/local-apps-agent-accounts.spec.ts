import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { agentAccountsApp } from "../support/agent-accounts-app.ts";
import { localAgent } from "../support/local-links.ts";
import { pairLocalOperator } from "../support/mcp-consent.ts";
import { consentTo, revokeClientGrants } from "../support/mcp-connections.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const Saved = Schema.Struct({ id: Schema.String });
const Issued = Schema.Struct({ connection: Schema.String, url: Schema.String });
const Completed = Schema.Struct({
  state: Schema.Struct({
    status: Schema.Literal("completed"),
    account: Schema.Struct({ id: Schema.String }),
  }),
});
const Links = Schema.Array(
  Schema.Struct({ requirement: Schema.String, account: Schema.Struct({ id: Schema.String }) }),
);
const Linked = Schema.Struct({
  account: Schema.Struct({ id: Schema.String }),
  check: Schema.optionalKey(Schema.Struct({ kind: Schema.String, message: Schema.String })),
});
const Execution = Schema.Struct({
  execution: Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({
        message: Schema.String,
        response: Schema.Struct({ code: Schema.String, status: Schema.Number }),
      }),
    }),
  ]),
});
const Events = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({
      value: Schema.Array(Schema.Struct({ kind: Schema.String, who: Schema.String })),
    }),
  }),
});

layer(TestLive)("Local agent account tools", (it) => {
  it.effect(scenarios.localAppsAgentAccounts.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { api, agent, target } = yield* localAgent;
        const mcp = yield* McpClient;
        const deploy = (name: string, checked: boolean) =>
          Effect.gen(function* () {
            const deployed = yield* api.request(agent, "POST", "/v1/apps/deploy", {
              owner: "local",
              name: `${name} ${randomUUID().slice(0, 8)}`,
              files: agentAccountsApp(name.toLowerCase().replaceAll(" ", "-"), checked),
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            return (yield* body(Deployed, deployed)).app;
          });
        const save = (app: string, key: string) =>
          Effect.gen(function* () {
            const started = yield* body(
              Connection,
              yield* api.request(agent, "POST", "/v1/account-connections", {
                owner: "local",
                target: { app, requirement: "key", scope: "user" },
              }),
            );
            const saved = yield* api.request(agent, "POST", "/v1/account-connections/submit", {
              connection: started.id,
              owner: "local",
              method: "key",
              label: key,
              fields: { api_key: key },
            });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            return (yield* body(Saved, saved)).id;
          });
        const plain = yield* deploy("Agent plain", false);
        const app = yield* deploy("Agent checked", true);
        const client = yield* mcp.connect(target.apiKey, "local-agent-accounts");
        const run = (step: string, code: string) =>
          client
            .use(step, (client, signal) =>
              client.callTool({ name: "execute", arguments: { code } }, undefined, { signal }),
            )
            .pipe(
              Effect.flatMap((result) =>
                Schema.decodeUnknownEffect(Execution)(result.structuredContent),
              ),
              Effect.map(({ execution }) => execution),
            );
        const execute = <A>(step: string, code: string, schema: Schema.Codec<A>) =>
          Effect.flatMap(run(step, code), (execution) =>
            execution.ok
              ? Schema.decodeUnknownEffect(schema)(execution.value)
              : Effect.die(new Error(`${step}: ${JSON.stringify(execution)}`)),
          );
        const at = (extra: Record<string, string> = {}) =>
          JSON.stringify({ path: { app: app.id, ...extra } });
        const listed = (scope: "user" | "app") =>
          Effect.map(
            execute(
              `List the ${scope} links`,
              `return await tools.executor.appAccounts.${scope}List(${at()});`,
              Links,
            ),
            (links) => links.map((link) => [link.requirement, link.account.id]),
          );

        const issued = yield* execute(
          "Ask for a connection link",
          `return await tools.executor.appAccounts.userConnect({ ...${at({ requirement: "key" })}, body: {} });`,
          Issued,
        );
        const submitted = yield* api.request(agent, "POST", "/account-connect/api/submit", {
          connection: issued.connection,
          token: new URLSearchParams(new URL(issued.url).hash.slice(1)).get("token"),
          method: "key",
          label: "agent-good",
          fields: { api_key: `good-${randomUUID()}` },
        });
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const completed = yield* execute(
          "Read the completed connection",
          `return await tools.executor.accountConnections.get({ path: { connection: ${JSON.stringify(issued.connection)} } });`,
          Completed,
        );
        const mine = completed.state.account.id;
        expect(yield* listed("user")).toEqual([["key", mine]]);

        yield* execute(
          "Unlink it",
          `return await tools.executor.appAccounts.userUnlink(${at({ requirement: "key", account: mine })});`,
          Schema.Struct({ requirement: Schema.Literal("key"), account: Schema.Literal(mine) }),
        );
        expect(yield* listed("user")).toEqual([]);
        const unlinked = client
          .use("Read the app's hook events", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].events`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
          )
          .pipe(
            Effect.flatMap((result) =>
              Schema.decodeUnknownEffect(Events)(result.structuredContent),
            ),
            Effect.map((events) =>
              events.execution.value.value.filter((event) => event.kind === "unlink"),
            ),
            Effect.flatMap((unlinks) =>
              unlinks.length === 0
                ? Effect.fail("unlink hook pending" as const)
                : Effect.succeed(unlinks),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
        expect((yield* unlinked).length, "the unlink ran the app's unlink hook").toBe(1);

        const badKey = `bad-${randomUUID()}`;
        const bad = yield* save(plain.id, badKey);
        const good = yield* save(plain.id, `good-${randomUUID()}`);
        const refused = yield* run(
          "Link the saved bad key",
          `return await tools.executor.appAccounts.userLink(${at({ requirement: "key", account: bad })});`,
        );
        expect(refused.ok).toBe(false);
        if (refused.ok) return;
        expect(refused.error.response).toEqual({ code: "AccountCheckRefused", status: 422 });
        expect(refused.error.message).toContain("The service refused");
        expect(refused.error.message).not.toContain(badKey);
        expect(yield* listed("user")).toEqual([]);
        const passed = yield* execute(
          "Link the saved good key",
          `return await tools.executor.appAccounts.userLink(${at({ requirement: "key", account: good })});`,
          Linked,
        );
        expect(passed.account.id).toBe(good);
        expect(passed.check).toBeUndefined();
        expect(yield* listed("user")).toEqual([["key", good]]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAgentAccountsPin.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { api, agent, target } = yield* localAgent;
        const mcp = yield* McpClient;
        const operator = yield* pairLocalOperator;
        const fingerprint = (value: string) =>
          createHash("sha256").update(value).digest("hex").slice(0, 16);
        const deployed = yield* api.request(agent, "POST", "/v1/apps/deploy", {
          owner: "local",
          name: `Agent local pin ${randomUUID().slice(0, 8)}`,
          files: agentAccountsApp("agent-local-pin"),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = (yield* body(Deployed, deployed)).app;
        const save = (key: string) =>
          Effect.gen(function* () {
            const started = yield* body(
              Connection,
              yield* api.request(agent, "POST", "/v1/account-connections", {
                owner: "local",
                target: { app: app.id, requirement: "key", scope: "user" },
              }),
            );
            const saved = yield* api.request(agent, "POST", "/v1/account-connections/submit", {
              connection: started.id,
              owner: "local",
              method: "key",
              label: key,
              fields: { api_key: key },
            });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            return (yield* body(Saved, saved)).id;
          });
        const firstKey = `first-${randomUUID()}`,
          secondKey = `second-${randomUUID()}`;
        const first = yield* save(firstKey);
        const second = yield* save(secondKey);
        const mineThrough = (
          client: Effect.Success<ReturnType<typeof mcp.connect>>,
          step: string,
        ) =>
          client
            .use(step, (client, signal) =>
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
            )
            .pipe(
              Effect.map((result) => JSON.stringify(result.structuredContent ?? result.content)),
            );
        const unpinned = yield* mcp.connect(target.apiKey, "local-unpinned");

        const clients: string[] = [];
        yield* revokeClientGrants(operator, () => clients);
        const created = yield* api.request(operator, "POST", "/dashboard/api/mcp/connections", {
          id: randomUUID(),
          name: `Local pin ${randomUUID().slice(0, 6)}`,
          apps: [
            { app: app.id, runsAs: [{ kind: "account", id: second }], tools: { kind: "all" } },
          ],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const connection = yield* body(
          Schema.Struct({ id: Schema.String, url: Schema.String }),
          created,
        );
        const consent = yield* consentTo(operator, connection.url);
        clients.push(consent.clientId);
        expect(consent.status, JSON.stringify(consent)).toBe(200);
        const pinned = yield* mcp.connect(yield* consent.tokens, "local-pinned", {
          connection: connection.id,
        });
        expect(
          yield* mineThrough(pinned, "The pinned connection's call"),
          "a pinned call on local uses exactly the pinned account",
        ).toContain(fingerprint(secondKey));

        const relinked = yield* api.request(
          agent,
          "PUT",
          `/dashboard/api/apps/${app.id}/accounts/user/key/${first}`,
        );
        expect(relinked.status, JSON.stringify(relinked.body)).toBe(200);
        expect(yield* mineThrough(unpinned, "An unpinned call after the re-link")).toContain(
          fingerprint(firstKey),
        );
        const held = yield* mineThrough(pinned, "The pinned connection after the re-link");
        expect(held, "the pinned connection never falls back to the new link").not.toContain(
          fingerprint(firstKey),
        );
        expect(held, "it answers that the pinned account is not linked").toContain("error:");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
