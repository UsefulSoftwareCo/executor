import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { connectMcpApps, probeMcp } from "../support/mcp-apps-client.ts";
import { McpClient } from "../support/mcp-client.ts";
import { clientGrantId, consentTo, refreshGrant } from "../support/mcp-connections.ts";
import { legacyStorage } from "../support/legacy-storage.ts";
import { serverControl } from "../support/server-control.ts";
import { Target } from "../support/platform.ts";
import { targetHosts } from "../support/role-hosts.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

layer(HostedLive, { excludeTestServices: true })("An app's MCP grant and its slug", (it) => {
  it.effect(
    scenarios.selfHostAppsAppGrantBinding.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
          const mcp = targetHosts(yield* Target).mcp;
          const organization = { "x-executor-organization": actors.organization.id };
          const bearer = (token: Redacted.Redacted<string>) => ({
            authorization: `Bearer ${Redacted.value(token)}`,
            ...organization,
          });
          const endpointOf = (slug: string) => `${mcp}/mcp/apps/${slug}`;
          let endpoint = "";
          const reaches = (token: Redacted.Redacted<string>) =>
            Effect.scoped(
              Effect.flatMap(connectMcpApps(endpoint, bearer(token)), (client) => client.listTools),
            ).pipe(Effect.map((listed) => listed.tools.map((tool) => tool.name).sort()));
          const authorized = (slug: string) =>
            Effect.gen(function* () {
              const consented = yield* consentTo(
                actors.owner,
                `${mcp}/mcp/apps/${slug}`,
                organization,
              );
              expect(consented.refused, "the app's MCP URL reaches consent").toBeNull();
              return { clientId: consented.clientId, tokens: yield* consented.tokenPair };
            });

          const name = `Grant binding ${randomUUID().slice(0, 8)}`;
          const first = yield* deploy(actors.owner, name, callersApartApp("first"));
          yield* setAudience(first.id, { kind: "everyone" });
          endpoint = endpointOf(first.slug);
          const firstGrant = yield* authorized(first.slug);
          expect(
            yield* reaches(firstGrant.tokens.access),
            "the grant reaches the app it was given for",
          ).toEqual(["ask", "caller", "slow_caller"]);

          const removed = yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${first.id}`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const second = yield* deploy(actors.owner, name, callersApartApp("second"));
          yield* setAudience(second.id, { kind: "everyone" });
          expect(second.slug, "a new app takes the removed app's slug").toBe(first.slug);
          expect(second.id).not.toBe(first.id);
          expect(
            (yield* probeMcp(endpoint, bearer(firstGrant.tokens.access))).status,
            "the removed app's grant does not reach the new app under its old slug",
          ).toBe(401);
          expect(
            (yield* refreshGrant(firstGrant.clientId, firstGrant.tokens.refresh)).status,
            "the removed app's grant was revoked, so it cannot be refreshed",
          ).not.toBe(200);
          const secondGrant = yield* authorized(second.slug);
          expect(
            yield* reaches(secondGrant.tokens.access),
            "a grant given for the new app reaches it",
          ).toEqual(["ask", "caller", "slow_caller"]);

          const renamedAway = `${name} renamed`;
          const kept = yield* authorized(second.slug);
          const renamed = yield* api.request(
            actors.owner,
            "PATCH",
            `${prefix}/apps/${second.id}/name`,
            { name: renamedAway },
          );
          expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
          const third = yield* deploy(actors.owner, name, callersApartApp("third"));
          yield* setAudience(third.id, { kind: "everyone" });
          expect(third.slug, "another app takes the renamed app's old slug").toBe(first.slug);
          expect(
            (yield* probeMcp(endpoint, bearer(kept.tokens.access))).status,
            "the renamed app's grant does not reach the app that now holds its old slug",
          ).toBe(401);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsAppGrantTokenEndpoint.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
          const mcp = targetHosts(yield* Target).mcp;
          const organization = { "x-executor-organization": actors.organization.id };
          const consentFor = (slug: string) =>
            Effect.tap(
              consentTo(actors.owner, `${mcp}/mcp/apps/${slug}`, organization),
              (consented) =>
                Effect.sync(() =>
                  expect(consented.refused, "the app's MCP URL reaches consent").toBeNull(),
                ),
            );

          const name = `Grant token ${randomUUID().slice(0, 8)}`;
          const first = yield* deploy(actors.owner, name, callersApartApp("first"));
          yield* setAudience(first.id, { kind: "everyone" });
          const delayed = yield* consentFor(first.slug);
          const removed = yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${first.id}`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const second = yield* deploy(actors.owner, name, callersApartApp("second"));
          yield* setAudience(second.id, { kind: "everyone" });
          expect(second.slug, "a new app takes the removed app's slug").toBe(first.slug);
          expect(
            yield* delayed.exchanged,
            "a code given for the removed app is refused at the token endpoint once another app holds its slug",
          ).toMatchObject({ status: 400, body: { error: "invalid_grant" } });

          const unbound = yield* consentFor(second.slug);
          const tokens = yield* unbound.tokenPair;
          const grant = yield* clientGrantId(actors.owner, unbound.clientId);
          yield* legacyStorage([
            { sql: "delete from apps_host_mcp_grants where grant_id = $1", params: [grant] },
          ]);
          yield* serverControl("start");
          expect(
            (yield* refreshGrant(unbound.clientId, tokens.refresh)).status,
            "a grant for an app's MCP URL with no binding to the app, as one made before bindings were kept, is refused at refresh",
          ).toBe(400);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
