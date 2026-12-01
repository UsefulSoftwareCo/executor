import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { consentTo } from "../support/mcp-connections.ts";
import { connectMcpApps } from "../support/mcp-apps-client.ts";
import { authorizeAnswer, sameLengthSlug } from "../support/authorize-answer.ts";
import { Browser } from "../support/browser.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { reveal } from "../support/failure-text.ts";
import { Target } from "../support/platform.ts";
import { targetHosts } from "../support/role-hosts.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";

const Organization = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });

const otherOrganization = Effect.gen(function* () {
  const { api, actors } = yield* selfHostAppsHostSetup;
  const suffix = randomUUID().slice(0, 8);
  const created = yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
    name: `Claims ${suffix}`,
    slug: `claims-${suffix}`,
    keepCurrentActiveOrganization: true,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const other = yield* body(Organization, created);
  yield* Effect.addFinalizer(() =>
    api.request(actors.member, "DELETE", `/api/organizations/${other.id}`).pipe(Effect.ignore),
  );
  return other;
});

layer(HostedLive, { excludeTestServices: true })("Cloud's held claims", (it) => {
  it.effect(scenarios.cloudAppsHostAmongVersioned.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, agent } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence,
          telemetry = yield* Telemetry;
        const marker = randomUUID().slice(0, 8);
        const other = yield* otherOrganization;
        const elsewhere = yield* api.request(
          actors.member,
          "POST",
          `/api/organizations/${other.id}/apps/deploy`,
          { name: `Elsewhere ${marker}`, files: newFormatPing("elsewhere") },
        );
        expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(200);
        const today = yield* Effect.forEach([1, 2, 3], (index) =>
          deploy(actors.owner, `Versioned ${marker} ${index}`, todaysFormatPing(`today ${index}`)),
        );
        const { raw } = yield* agent(actors.owner, "owner");
        const appsHostStatements = Effect.gen(function* () {
          const request = (yield* evidence.requests)
            .filter((entry) => entry.path === "/mcp")
            .at(-1);
          if (request === undefined)
            return yield* Effect.die(new Error("MCP request evidence missing"));
          return yield* telemetry.query(request.traceId).pipe(
            Effect.flatMap((result) => {
              const statements = result.data
                .filter(({ span }) => span.operationName === "sql.execute")
                .map(({ span }) => String(span.tags["db.query.text"] ?? ""));
              return statements.length === 0
                ? Effect.fail(new Error("SQL statements must reach the collector"))
                : Effect.succeed(statements.filter((text) => text.includes("apps_host_")));
            }),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
            Effect.timeout("25 seconds"),
          );
        });
        const callToday = (label: string) =>
          raw(label, "call", {
            calls: { path: `tools[${JSON.stringify(today[0]!.slug)}].ping`, input: {} },
          });
        yield* raw("Search with only versioned apps", "search", { query: "ping", limit: 100 });
        const allVersionedSearch = yield* appsHostStatements;
        const allVersionedCalled = yield* callToday("Call today's app with only versioned apps");
        const allVersionedCall = yield* appsHostStatements;
        const next = yield* deploy(actors.owner, `Unversioned ${marker}`, newFormatPing("next"));
        const searched = yield* raw("Search every app", "search", { query: "ping", limit: 100 });
        const searchStatements = yield* appsHostStatements;
        const reached = yield* raw("Call the new-format app", "call", {
          calls: { path: `tools[${JSON.stringify(next.slug)}].ping`, input: {} },
        });
        yield* evidence.json("cloud-among-versioned.json", {
          allVersionedSearch,
          allVersionedCall,
          searchStatements,
          found: JSON.stringify(searched.structuredContent).includes(next.slug),
        });
        expect(
          allVersionedSearch,
          "with every app of this organization in today's format, a search asks the app host nothing, though another organization on the stage serves a new-format app",
        ).toEqual([]);
        const shownCall = JSON.stringify(allVersionedCall);
        expect(
          allVersionedCall,
          `on Cloud a call into a today's-format app makes exactly one app-host read, of the called app's own active deployment: ${shownCall}`,
        ).toHaveLength(1);
        expect(
          /from apps_host_active a join apps_host_deployments d on d\.id = a\.deployment(?:\s+join executor_apps e on e\.id = a\.app and e\.active_deployment is null)?\s+where a\.app in \(\$1\)\s*(?:\/\*traceparent='[0-9a-f-]+'\*\/\s*)?$/u.test(
            allVersionedCall[0] ?? "",
          ),
          `that read names one app, never the organization's or the stage's apps: ${shownCall}`,
        ).toBe(true);
        expect(JSON.stringify(allVersionedCalled.structuredContent)).toContain("pong today 1");
        expect(
          searchStatements.length,
          `once this organization has a new-format app, the same search does ask the app host, so the measure sees its statements: ${JSON.stringify(searchStatements)}`,
        ).toBeGreaterThan(0);
        expect(JSON.stringify(searched.structuredContent), "search finds it").toContain(next.slug);
        expect(
          JSON.stringify(searched.structuredContent),
          "and never the other organization's new-format app",
        ).not.toContain("Elsewhere");
        expect(JSON.stringify(reached.structuredContent)).toContain("pong next");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsOAuthAppResourceOn.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const browser = yield* Browser,
          oauth = yield* McpOAuth;
        const mcp = targetHosts(yield* Target).mcp;
        const resource = (slug: string) => `${mcp}/mcp/apps/${slug}`;
        const unknown = yield* consentTo(
          actors.owner,
          resource(`nobody-${randomUUID().slice(0, 8)}`),
        );
        expect(
          unknown.refused,
          "a slug that is no new-format app is no OAuth resource on Cloud",
        ).toBe("invalid_target");
        const app = yield* deploy(
          actors.owner,
          `Cloud OAuth resource ${randomUUID().slice(0, 8)}`,
          callersApartApp("cloud-oauth-resource"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const served = yield* consentTo(actors.owner, resource(app.slug));
        expect(served.refused, "a deployed new-format app's MCP URL reaches consent").toBeNull();
        const today = yield* deploy(
          actors.owner,
          `Cloud OAuth today ${randomUUID().slice(0, 8)}`,
          todaysFormatPing("today"),
        );
        const todays = yield* consentTo(actors.owner, resource(today.slug));
        expect(todays.refused, "a today's-format app's slug is no new-format OAuth resource").toBe(
          "invalid_target",
        );

        const other = yield* otherOrganization;
        const evidence = yield* Evidence;
        const theirsDeployed = yield* api.request(
          actors.member,
          "POST",
          `/api/organizations/${other.id}/apps/deploy`,
          { name: `Theirs ${randomUUID().slice(0, 8)}`, files: callersApartApp("theirs") },
        );
        expect(theirsDeployed.status, JSON.stringify(theirsDeployed.body)).toBe(200);
        const theirs = yield* body(Deployed, theirsDeployed);
        const origin = (yield* Target).metadata.origin;
        const listedWith = (slug: string, token: string, organization?: string) =>
          Effect.result(
            Effect.flatMap(
              connectMcpApps(`${origin}/mcp/apps/${slug}`, {
                authorization: `Bearer ${token}`,
                ...(organization === undefined ? {} : { "x-executor-organization": organization }),
              }),
              (client) => client.listTools,
            ),
          ).pipe(Effect.scoped);
        yield* browser.login(actors.owner);
        const ownGrant = yield* oauth.authorizeApp(app.slug);
        const home = yield* listedWith(app.slug, reveal(ownGrant.tokens).access_token);
        expect(
          home._tag,
          `the owner's app grant reaches their own organization's app: ${home._tag === "Failure" ? String(home.failure) : ""}`,
        ).toBe("Success");
        const nobody = sameLengthSlug(theirs.slug.length);
        const forTheirs = yield* authorizeAnswer(actors.owner, resource(theirs.slug), theirs.slug);
        const forNobody = yield* authorizeAnswer(actors.owner, resource(nobody), nobody);
        yield* evidence.json("cloud-oauth-across-answers.json", { forTheirs, forNobody });
        expect(
          { status: forTheirs.status, body: forTheirs.body, headers: forTheirs.headers },
          "another organization's app slug is answered exactly as an unknown slug of the same length",
        ).toEqual({ status: forNobody.status, body: forNobody.body, headers: forNobody.headers });
        expect(forTheirs.body, "refused as no resource").toContain("invalid_target");
        const across = yield* consentTo(actors.owner, resource(theirs.slug));
        yield* evidence.json("cloud-oauth-across.json", {
          refused: across.refused,
          note: "whether authorize reaches consent for another organization's app slug",
        });
        if (across.refused === null) {
          const theirGrant = yield* Effect.result(oauth.authorizeApp(theirs.slug));
          yield* evidence.json("cloud-oauth-across-grant.json", { issued: theirGrant._tag });
          if (theirGrant._tag === "Success") {
            const token = reveal(theirGrant.success.tokens).access_token;
            const reached = yield* listedWith(theirs.slug, token, other.id);
            expect(
              reached._tag,
              "a grant the owner obtained for another organization's app slug never reaches that organization's app",
            ).toBe("Failure");
            const asHome = yield* listedWith(theirs.slug, token);
            expect(
              asHome._tag,
              "nor anything at that slug in the owner's own organization, which has no such app",
            ).toBe("Failure");
          }
        } else expect(across.refused).toBe("invalid_target");
      }).pipe(Effect.provide(McpClient.layer), Effect.provide(McpOAuth.layer)),
    ),
  );
});
