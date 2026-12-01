import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { sameLengthSlug } from "../support/authorize-answer.ts";
import { Evidence } from "../support/evidence.ts";
import { connectMcpApps, probeMcp } from "../support/mcp-apps-client.ts";
import { McpClient } from "../support/mcp-client.ts";
import { consentTo, refreshGrant } from "../support/mcp-connections.ts";
import { Target } from "../support/platform.ts";
import { targetHosts } from "../support/role-hosts.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Organization = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Cloud: an app's MCP grant and its slug", (it) => {
  it.effect(
    scenarios.cloudAppsAppGrantBinding.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const mcp = targetHosts(yield* Target).mcp;
          const organization = { "x-executor-organization": actors.organization.id };
          const bearer = (token: Redacted.Redacted<string>, headers = organization) => ({
            authorization: `Bearer ${Redacted.value(token)}`,
            ...headers,
          });
          const endpointOf = (slug: string) => `${mcp}/mcp/apps/${slug}`;
          const reaches = (endpoint: string, token: Redacted.Redacted<string>) =>
            Effect.scoped(
              Effect.flatMap(connectMcpApps(endpoint, bearer(token)), (client) => client.listTools),
            ).pipe(Effect.map((listed) => listed.tools.map((tool) => tool.name).sort()));
          const authorized = (slug: string) =>
            Effect.gen(function* () {
              const consented = yield* consentTo(actors.owner, endpointOf(slug), organization);
              expect(consented.refused, "the app's MCP URL reaches consent").toBeNull();
              expect(consented.status, "consent binds the grant to the app").toBe(200);
              return { clientId: consented.clientId, tokens: yield* consented.tokenPair };
            });

          const name = `Cloud grant binding ${randomUUID().slice(0, 8)}`;
          const first = yield* deploy(actors.owner, name, callersApartApp("first"));
          yield* setAudience(first.id, { kind: "everyone" });
          const endpoint = endpointOf(first.slug);
          const firstGrant = yield* authorized(first.slug);
          expect(
            yield* reaches(endpoint, firstGrant.tokens.access),
            "on Cloud an app grant reaches the app it was given for",
          ).toEqual(["ask", "caller", "slow_caller"]);
          const refreshed = yield* refreshGrant(firstGrant.clientId, firstGrant.tokens.refresh);
          expect(refreshed.status, "a live app grant refreshes").toBe(200);
          const current = refreshed.tokens ?? firstGrant.tokens;
          expect(
            yield* reaches(endpoint, current.access),
            "and the refreshed grant still reaches the app",
          ).toEqual(["ask", "caller", "slow_caller"]);

          const removed = yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${first.id}`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const second = yield* deploy(actors.owner, name, callersApartApp("second"));
          yield* setAudience(second.id, { kind: "everyone" });
          expect(second.slug, "a new app takes the removed app's slug").toBe(first.slug);
          expect(second.id).not.toBe(first.id);
          expect(
            (yield* probeMcp(endpoint, bearer(current.access))).status,
            "the removed app's grant, no longer bound to a live app, does not reach the new app under its old slug",
          ).toBe(401);
          expect(
            (yield* refreshGrant(firstGrant.clientId, current.refresh)).status,
            "the removed app's grant is refused at refresh and revoked",
          ).not.toBe(200);
          const secondGrant = yield* authorized(second.slug);
          expect(
            yield* reaches(endpoint, secondGrant.tokens.access),
            "a grant given for the new app reaches it",
          ).toEqual(["ask", "caller", "slow_caller"]);

          const kept = yield* authorized(second.slug);
          const renamed = yield* api.request(
            actors.owner,
            "PATCH",
            `${prefix}/apps/${second.id}/name`,
            { name: `${name} renamed` },
          );
          expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
          const third = yield* deploy(actors.owner, name, callersApartApp("third"));
          yield* setAudience(third.id, { kind: "everyone" });
          expect(third.slug, "another app takes the renamed app's old slug").toBe(first.slug);
          expect(
            (yield* probeMcp(endpoint, bearer(kept.tokens.access))).status,
            "the renamed app's grant does not reach the app that now holds its old slug",
          ).toBe(401);

          const suffix = randomUUID().slice(0, 8);
          const created = yield* api.request(
            actors.member,
            "POST",
            "/api/auth/organization/create",
            {
              name: `Grant binding elsewhere ${suffix}`,
              slug: `grant-binding-${suffix}`,
              keepCurrentActiveOrganization: true,
            },
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const other = yield* body(Organization, created);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.member, "DELETE", `/api/organizations/${other.id}`)
              .pipe(Effect.ignore),
          );
          const theirsDeployed = yield* api.request(
            actors.member,
            "POST",
            `/api/organizations/${other.id}/apps/deploy`,
            { name: `Theirs ${suffix}`, files: callersApartApp("theirs") },
          );
          expect(theirsDeployed.status, JSON.stringify(theirsDeployed.body)).toBe(200);
          const theirs = yield* body(Deployed, theirsDeployed);
          const across = yield* consentTo(actors.owner, endpointOf(theirs.slug), organization);
          const nowhere = yield* consentTo(
            actors.owner,
            endpointOf(sameLengthSlug(theirs.slug.length)),
            organization,
          );
          yield* evidence.json("cloud-grant-binding-across.json", {
            refused: across.refused,
            status: across.status,
            nowhere: { refused: nowhere.refused, status: nowhere.status },
          });
          expect(
            { refused: across.refused, status: across.status },
            "consent for another organization's app slug is answered exactly as for a slug of the same length that is no app anywhere",
          ).toEqual({ refused: nowhere.refused, status: nowhere.status });
          if (across.refused === null)
            expect(
              across.status,
              "consent for another organization's app slug binds nothing, since the owner's organization has no app with that slug, so it is refused",
            ).toBe(403);
          else
            expect(across.refused, "or authorize refuses it as no resource").toBe("invalid_target");
          const naming = yield* probeMcp(
            endpointOf(theirs.slug),
            bearer(secondGrant.tokens.access, { "x-executor-organization": other.id }),
          );
          expect(
            naming.status,
            "a live grant from the owner's organization, naming the other organization, is refused there: the owner is not its member",
          ).toBe(403);
          const asHome = yield* probeMcp(
            endpointOf(theirs.slug),
            bearer(secondGrant.tokens.access),
          );
          expect(
            asHome.status,
            "and naming its own organization, the grant is bound to another app, so it does not reach the other organization's slug",
          ).toBe(401);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
