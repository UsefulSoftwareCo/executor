import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { otherOrigin, shopApi } from "../support/openapi-api.ts";
import { holdingApi, holdingToolsApp } from "../support/openapi-holding-api.ts";
import { shopDocument } from "../support/openapi-document.ts";
import { openapiToolsApp, openapiToolsManifest } from "../support/openapi-tools-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});

layer(HostedLive, { excludeTestServices: true })("Self-host OpenAPI tools", (it) => {
  it.effect(
    scenarios.selfHostAppsOpenapiTools.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const elsewhere = yield* otherOrigin;
          const stripe = yield* shopApi(`${elsewhere.url}/stolen`, shopDocument);
          const fetchedDocument = Effect.map(
            stripe.received,
            (all) => all.filter((entry) => entry.url === "/openapi.json").length,
          );
          const app = yield* deploy(actors.owner, `Stripe tools ${randomUUID().slice(0, 8)}`, [
            openapiToolsManifest,
            openapiToolsApp(stripe.url),
          ]);
          const atDeploy = yield* fetchedDocument;
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "stripe", stripe.token);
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
          const calls = (yield* stripe.received).filter((entry) => entry.url !== "/openapi.json");
          yield* evidence.json("openapi-tools.json", {
            documentFetchesAtDeploy: atDeploy,
            documentFetches: yield* fetchedDocument,
            calls: calls.map((entry) => `${entry.method} ${entry.url}`),
            elsewhere: (yield* elsewhere.received).length,
          });
          expect(atDeploy, "the deploy's listing fetched and stored the document").toBe(1);
          expect(yield* fetchedDocument, "no search or call fetched the document again").toBe(1);
          expect(calls.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
            "GET /v1/customers?limit=2",
            "POST /v1/refunds",
            "GET /v1/away",
          ]);
          expect(
            calls.every((entry) => entry.headers["authorization"] === `Bearer ${stripe.token}`),
            "every call carried the app account's key",
          ).toBe(true);
          expect(yield* elsewhere.received, "nothing reached the other origin").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsOpenapiCancel.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const reports = yield* holdingApi;
          const app = yield* deploy(actors.owner, `Report tools ${randomUUID().slice(0, 8)}`, [
            openapiToolsManifest,
            holdingToolsApp(reports.url),
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "reports", reports.token);
          const member = yield* agent(actors.member, "member");
          const call = yield* Effect.forkChild(
            member.raw("Call the report, then stop", "call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].reports.GetReport`, input: {} },
            }),
          );
          yield* reports.bodyStarted.pipe(
            Effect.timeoutOrElse({
              duration: "60 seconds",
              orElse: () => Effect.die("The report's upstream never started its body"),
            }),
          );
          yield* Fiber.interrupt(call);
          yield* reports.closedWhileHeld("10 seconds");
          const afterCancelNotice = yield* reports.outcome;
          yield* member.disconnect;
          yield* reports.closedWhileHeld("15 seconds");
          const outcome = yield* reports.outcome;
          yield* evidence.json("openapi-cancel.json", {
            afterCancelNotice,
            afterDisconnect: outcome,
          });
          expect(
            outcome.closedWhileHeld,
            "when the caller stopped, the upstream's reader was cancelled while its body was still held",
          ).toBe(true);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
