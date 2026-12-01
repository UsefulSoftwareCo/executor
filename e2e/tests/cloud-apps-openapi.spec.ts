import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { shopDocument } from "../support/openapi-document.ts";
import { apiApp, sinkApp } from "../support/openapi-standin-apps.ts";
import { openapiToolsApp, openapiToolsManifest } from "../support/openapi-tools-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});
const Facts = Schema.Struct({
  address: Schema.Struct({ url: Schema.String, status: Schema.String }),
});
const Received = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      method: Schema.String,
      url: Schema.String,
      authorization: Schema.NullOr(Schema.String),
      body: Schema.String,
    }),
  ),
);

layer(HostedLive, { excludeTestServices: true })("Cloud OpenAPI tools", (it) => {
  it.effect(
    scenarios.cloudAppsOpenapiTools.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, redeploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const token = `stripe-${randomUUID()}`;
          const originOf = (app: { readonly id: string }) =>
            Effect.gen(function* () {
              const found = yield* body(
                Facts,
                yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/host`),
              );
              if (found.address.status !== "ready")
                return yield* Effect.fail(new Error(`The address is ${found.address.status}`));
              return new URL(found.address.url).origin;
            }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          const receivedAt = (origin: string) =>
            Effect.flatMap(HttpClient.HttpClient, (client) =>
              client.execute(HttpClientRequest.get(`${origin}/received`)),
            ).pipe(
              Effect.flatMap((response) => response.text),
              Effect.flatMap(Schema.decodeUnknownEffect(Received)),
              Effect.provide(FetchHttpClient.layer),
            );
          const sink = yield* deploy(actors.owner, `OpenAPI sink ${suffix}`, sinkApp());
          const elsewhere = yield* originOf(sink);
          const standIn = yield* deploy(
            actors.owner,
            `OpenAPI stand-in ${suffix}`,
            apiApp({ token, elsewhere: `${elsewhere}/stolen`, document: {} }),
          );
          const apiOrigin = yield* originOf(standIn);
          yield* redeploy(
            actors.owner,
            standIn.id,
            apiApp({
              token,
              elsewhere: `${elsewhere}/stolen`,
              document: shopDocument(apiOrigin),
            }),
          );
          const documentFetches = Effect.map(
            receivedAt(apiOrigin),
            (all) => all.filter((entry) => entry.url.startsWith("/openapi.json")).length,
          );
          const app = yield* deploy(actors.owner, `Stripe tools ${suffix}`, [
            openapiToolsManifest,
            openapiToolsApp(apiOrigin),
          ]);
          const atDeploy = yield* documentFetches;
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "stripe", token);
          const member = yield* agent(actors.member, "member");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const found = yield* member.tool(
            "Search the Stripe tools",
            "search",
            { namespace: app.slug, query: "", limit: 100 },
            Searched,
          );
          expect(found.items.map((item) => item.path).toSorted()).toEqual(
            ["stripe.GetAway", "stripe.GetCustomers", "stripe.PostRefunds"].map(path).toSorted(),
          );
          const listed = yield* member.raw("Call the GET", "call", {
            calls: { path: path("stripe.GetCustomers"), input: { query: { limit: 2 } } },
          });
          expect(JSON.stringify(listed.structuredContent)).toContain("cus_1");
          const refunded = yield* member.raw("Call the POST", "call", {
            calls: {
              path: path("stripe.PostRefunds"),
              input: { body: { charge: "ch_1", amount: 300 } },
            },
          });
          expect(JSON.stringify(refunded.structuredContent)).toContain("ch_1");
          yield* member.raw("Call the redirect away", "call", {
            calls: { path: path("stripe.GetAway"), input: {} },
          });
          const calls = (yield* receivedAt(apiOrigin)).filter(
            (entry) => !entry.url.startsWith("/openapi.json"),
          );
          const stolen = yield* receivedAt(elsewhere);
          yield* evidence.json("openapi-tools.json", {
            documentFetchesAtDeploy: atDeploy,
            documentFetches: yield* documentFetches,
            calls: calls.map((entry) => `${entry.method} ${entry.url}`),
            elsewhere: stolen.length,
          });
          expect(atDeploy, "the deploy's listing fetched and stored the document").toBe(1);
          expect(yield* documentFetches, "no search or call fetched the document again").toBe(1);
          expect(calls.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
            "GET /v1/customers?limit=2",
            "POST /v1/refunds",
            "GET /v1/away",
          ]);
          expect(
            calls.every((entry) => entry.authorization === `Bearer ${token}`),
            "every call carried the app account's key",
          ).toBe(true);
          expect(stolen, "nothing reached the other origin").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
