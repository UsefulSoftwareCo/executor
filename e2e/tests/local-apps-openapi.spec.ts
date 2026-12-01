import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Redacted, Schema } from "effect";
import { shopDocument } from "../support/openapi-document.ts";
import { Api, body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import {
  declaredConflictRecovery,
  declaredErrorApi,
  otherOrigin,
  shopApi,
} from "../support/openapi-api.ts";
import { holdingApi, holdingToolsApp } from "../support/openapi-holding-api.ts";
import { openapiToolsApp, openapiToolsManifest } from "../support/openapi-tools-app.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});
const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, signature: Schema.String })),
});
const PendingApproval = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

layer(TestLive, { excludeTestServices: true })("Local app host, OpenAPI tools", (it) => {
  it.effect(scenarios.localAppsHostOpenapiTools.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const elsewhere = yield* otherOrigin;
        const shop = yield* shopApi(`${elsewhere.url}/stolen`, shopDocument);
        const fetchedDocument = Effect.map(
          shop.received,
          (all) => all.filter((entry) => entry.url === "/openapi.json").length,
        );
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Stripe tools",
            files: [openapiToolsManifest, openapiToolsApp(shop.url, ["PostRefunds", "GetAway"])],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const atDeploy = yield* fetchedDocument;
        const connection = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* session.send(
            "POST",
            "/v1/account-connections",
            { owner: "local", target: { app: app.id, requirement: "stripe", scope: "app" } },
            headers,
          ),
        );
        const submitted = yield* session.send(
          "POST",
          "/v1/account-connections/submit",
          {
            connection: connection.id,
            owner: "local",
            method: "key",
            label: "Stripe",
            fields: { api_key: shop.token },
          },
          headers,
        );
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-openapi-tools");
        const asked: Array<string> = [];
        const tool = (label: string, name: string, args: unknown) =>
          Effect.gen(function* () {
            let result = yield* client.use(label, (client, signal) =>
              client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                signal,
              }),
            );
            for (let round = 1; round <= 5; round++) {
              const pending = Schema.decodeUnknownOption(PendingApproval)(result.structuredContent);
              if (pending._tag === "None") break;
              asked.push(label);
              result = yield* client.use(`${label}: approve`, (client, signal) =>
                client.callTool(
                  {
                    name: "resume",
                    arguments: {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              );
            }
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return result;
          });
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const found = yield* Schema.decodeUnknownEffect(Searched)(
          (yield* tool("Search the Stripe tools", "search", {
            namespace: app.slug,
            query: "",
            limit: 100,
          })).structuredContent,
        );
        expect(found.items.map((item) => item.path).toSorted()).toEqual(
          ["stripe.GetAway", "stripe.GetCustomers", "stripe.PostRefunds"].map(path).toSorted(),
        );
        const byDescription = yield* Schema.decodeUnknownEffect(Searched)(
          (yield* tool("Search the Stripe tools by a description", "search", {
            namespace: app.slug,
            query: "list",
            limit: 100,
          })).structuredContent,
        );
        const summary = byDescription.items.find(
          (item) => item.path === path("stripe.GetCustomers"),
        );
        expect(summary, "the summarised GET is found by its description").toBeDefined();
        expect(summary?.input, "search indexed the summary, not the full schema").not.toContain(
          "limit",
        );
        const described = yield* Schema.decodeUnknownEffect(Described)(
          (yield* tool("Describe Stripe tools", "describe", {
            paths: [path("stripe.PostRefunds"), path("stripe.GetCustomers")],
          })).structuredContent,
        );
        expect(described.items.map((item) => item.path)).toEqual([
          path("stripe.PostRefunds"),
          path("stripe.GetCustomers"),
        ]);
        expect(described.items[0]?.signature).toContain("charge");
        expect(described.items[1]?.signature, "describe filled in the full schema").toContain(
          "limit",
        );
        const listed = yield* tool("Call the GET", "call", {
          calls: { path: path("stripe.GetCustomers"), input: { query: { limit: 2 } } },
        });
        expect(JSON.stringify(listed.structuredContent)).toContain("cus_1");
        expect(asked, "the summarised read-only GET ran unasked").toEqual([]);
        const refunded = yield* tool("Call the POST", "call", {
          calls: {
            path: path("stripe.PostRefunds"),
            input: { body: { charge: "ch_1", amount: 300 } },
          },
        });
        expect(JSON.stringify(refunded.structuredContent)).toContain("ch_1");
        expect(asked, "the summarised POST still asked first").toEqual(["Call the POST"]);
        const automatic = yield* mcp.connect(target.apiKey, "local-apps-openapi-tools-automatic", {
          mode: "automatic",
        });
        const awayAsked = yield* automatic.use(
          "Call the read the app asks about",
          (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path: path("stripe.GetAway"), input: {} } } },
              undefined,
              { signal },
            ),
        );
        const awayPending = yield* Schema.decodeUnknownEffect(PendingApproval)(
          awayAsked.structuredContent,
        );
        expect(
          (yield* shop.received).filter((entry) => entry.url === "/v1/away"),
          "in automatic mode, the read the app asks about reached nothing before it was approved",
        ).toEqual([]);
        const away = yield* automatic.use("Approve the read the app asks about", (client, signal) =>
          client.callTool(
            {
              name: "resume",
              arguments: {
                requestId: awayPending.requestId,
                response: { action: "accept", content: {} },
              },
            },
            undefined,
            { signal },
          ),
        );
        const calls = (yield* shop.received).filter((entry) => entry.url !== "/openapi.json");
        yield* evidence.json("openapi-tools.json", {
          documentFetchesAtDeploy: atDeploy,
          documentFetches: yield* fetchedDocument,
          calls: calls.map((entry) => `${entry.method} ${entry.url}`),
          away: away.structuredContent,
          asked,
          summaryInput: summary?.input,
          described: described.items,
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
          calls.every((entry) => entry.headers["authorization"] === `Bearer ${shop.token}`),
          "every call carried the app account's key",
        ).toBe(true);
        expect(yield* elsewhere.received, "nothing reached the other origin").toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.localAppsHostOpenapiCancel.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const reports = yield* holdingApi;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Report tools",
            files: [openapiToolsManifest, holdingToolsApp(reports.url)],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const connection = yield* body(
          Schema.Struct({ id: Schema.String }),
          yield* session.send(
            "POST",
            "/v1/account-connections",
            { owner: "local", target: { app: app.id, requirement: "reports", scope: "app" } },
            headers,
          ),
        );
        const submitted = yield* session.send(
          "POST",
          "/v1/account-connections/submit",
          {
            connection: connection.id,
            owner: "local",
            method: "key",
            label: "Reports",
            fields: { api_key: reports.token },
          },
          headers,
        );
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-openapi-cancel");
        const call = yield* Effect.forkChild(
          client.use("Call the report, then stop", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: {
                    path: `tools[${JSON.stringify(app.slug)}].reports.GetReport`,
                    input: {},
                  },
                },
              },
              undefined,
              { signal },
            ),
          ),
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
        yield* client.use("Disconnect", (client) => client.close());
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
  );
  it.effect(scenarios.localAppsOpenapiDeclaredErrorNoAdvice.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const records = yield* declaredErrorApi;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Declared records",
            files: [
              openapiToolsManifest,
              {
                path: "index.ts",
                content: `import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const Records = OpenApi.tools({
  prefix: "records",
  description: "The record store.",
  source: { url: ${JSON.stringify(`${records.url}/openapi.json`)} },
  allowedOrigin: ${JSON.stringify(records.url)},
});

export const app = Layer.mergeAll(Records).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "declared-records",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-openapi-declared");
        const called = yield* client.use("Read records the API refuses", (client, signal) =>
          client.callTool(
            {
              name: "execute",
              arguments: {
                code: `return await tools[${JSON.stringify(app.slug)}].records.ListRecords({});`,
              },
            },
            undefined,
            { signal },
          ),
        );
        yield* evidence.json("new-format-declared-error.json", called.structuredContent);
        const failure = (yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              ok: Schema.Literal(false),
              error: Schema.Struct({
                message: Schema.String,
                response: Schema.Record(Schema.String, Schema.Unknown),
              }),
            }),
          }),
        )(called.structuredContent)).execution.error;
        expect(failure.response).toMatchObject({ status: 409 });
        expect(
          JSON.stringify(called.structuredContent),
          "the recovery the API stated reaches the agent nowhere in the answer",
        ).not.toContain(declaredConflictRecovery.action);
        expect(JSON.stringify(called.structuredContent)).not.toContain(
          declaredConflictRecovery.instructions,
        );
        expect(
          failure.response,
          "a new-format app's declared error carries no advice of the API's or of Executor's",
        ).not.toHaveProperty("recovery");
        expect(
          failure.response["retryable"],
          "and offers no repeat: the flag its schema requires is always false",
        ).toBe(false);
        expect(failure.message).not.toContain("Recovery:");
        expect(failure.message).not.toContain("Retryable");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
