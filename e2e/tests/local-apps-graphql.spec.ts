import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { Api, body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  graphqlHostUpstream,
  graphqlToolsApp,
  graphqlToolsManifest,
} from "../support/graphql-host-upstream.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});
const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const PendingApproval = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

type Connected = Effect.Success<ReturnType<McpClient["Service"]["connect"]>>;

const approving = (client: Connected, label: string, name: string, args: unknown) =>
  Effect.gen(function* () {
    let result = yield* client.use(label, (client, signal) =>
      client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { signal }),
    );
    for (let round = 1; round <= 5; round++) {
      const pending = Schema.decodeUnknownOption(PendingApproval)(result.structuredContent);
      if (pending._tag === "None") return result;
      const requestId = pending.value.requestId;
      result = yield* client.use(`${label}: approve`, (client, signal) =>
        client.callTool(
          { name: "resume", arguments: { requestId, response: { action: "accept", content: {} } } },
          undefined,
          { signal },
        ),
      );
    }
    return result;
  });

layer(TestLive, { excludeTestServices: true })("Local GraphQL tools", (it) => {
  it.effect(scenarios.localAppsGraphqlTools.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* graphqlHostUpstream;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "GraphQL tools",
            files: [graphqlToolsManifest, graphqlToolsApp(upstream.url, ["query_viewer"])],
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
            { owner: "local", target: { app: app.id, requirement: "work", scope: "user" } },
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
            label: "Many",
            fields: { api_key: upstream.keys.many },
          },
          headers,
        );
        expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-graphql-tools");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].tracker.${name}`;
        const searched = yield* approving(client, "Search the app's tools", "search", {
          namespace: app.slug,
          query: "",
          limit: 100,
        });
        yield* evidence.json("search.json", searched.structuredContent);
        const found = yield* Schema.decodeUnknownEffect(Searched)(searched.structuredContent);
        expect(found.items.map((item) => item.path).toSorted()).toEqual(
          ["mutation_createIssue", "query_issues", "query_viewer"].map(path).toSorted(),
        );
        const byWords = yield* approving(client, "Search by words", "search", {
          namespace: app.slug,
          query: "create an issue",
          limit: 5,
        });
        const firstByWords = (yield* Schema.decodeUnknownEffect(Searched)(
          byWords.structuredContent,
        )).items[0]?.path;
        expect(firstByWords).toBe(path("mutation_createIssue"));
        yield* upstream.forget;
        const queried = yield* approving(client, "Call a query", "call", {
          calls: {
            path: path("query_issues"),
            input: { arguments: { first: 1 }, select: "id title" },
          },
        });
        const mutated = yield* approving(client, "Call a mutation", "call", {
          calls: {
            path: path("mutation_createIssue"),
            input: { arguments: { title: "From the agent" } },
          },
        });
        const received = yield* upstream.received;
        yield* evidence.json("calls.json", {
          queried: queried.structuredContent,
          mutated: mutated.structuredContent,
          received,
        });
        const valueOf = (structured: unknown) =>
          Effect.map(
            Schema.decodeUnknownEffect(Called)(structured),
            (called) => called.execution.value.value,
          );
        expect(yield* valueOf(queried.structuredContent)).toMatchObject({
          issues: [{ id: "1", title: "First of many" }],
        });
        expect(yield* valueOf(mutated.structuredContent)).toMatchObject({
          createIssue: { title: "From the agent", owner: "many" },
        });
        expect(
          received.map((row) => [row.member, row.introspection]),
          "both calls went with the linked key, and neither introspected",
        ).toEqual([
          ["many", false],
          ["many", false],
        ]);
        expect(received[1]?.query).toContain("mutation ($title: String!)");
        yield* upstream.forget;
        const automatic = yield* mcp.connect(target.apiKey, "local-apps-graphql-tools-automatic", {
          mode: "automatic",
        });
        const askedRead = yield* automatic.use(
          "Call the query the app asks about",
          (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path: path("query_viewer"), input: {} } } },
              undefined,
              { signal },
            ),
        );
        const pendingRead = yield* Schema.decodeUnknownEffect(PendingApproval)(
          askedRead.structuredContent,
        );
        expect(
          yield* upstream.received,
          "in automatic mode, the query the app asks about reached nothing before it was approved",
        ).toEqual([]);
        const approvedRead = yield* automatic.use("Approve the query", (client, signal) =>
          client.callTool(
            {
              name: "resume",
              arguments: {
                requestId: pendingRead.requestId,
                response: { action: "accept", content: {} },
              },
            },
            undefined,
            { signal },
          ),
        );
        yield* evidence.json("asked-query.json", {
          asked: askedRead.structuredContent,
          approved: approvedRead.structuredContent,
        });
        expect(
          (yield* upstream.received).map((row) => row.member),
          "once approved, the query ran once with the linked key",
        ).toEqual(["many"]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
