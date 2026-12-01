import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  graphqlStandInApp,
  graphqlToolsApp,
  graphqlToolsManifest,
} from "../support/graphql-host-upstream.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Received = Schema.Array(
  Schema.Struct({
    member: Schema.String,
    introspection: Schema.Boolean,
    query: Schema.String,
    variables: Schema.Unknown,
  }),
);
const Executed = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({ ok: Schema.Boolean, value: Schema.optional(Schema.Unknown) }),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Cloud GraphQL tools", (it) => {
  it.effect(
    scenarios.cloudAppsGraphqlMembers.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, prefix, actors, deploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const keys = { many: `gql-many-${randomUUID()}`, few: `gql-few-${randomUUID()}` };
          const standIn = yield* deploy(
            actors.owner,
            `GraphQL stand-in ${randomUUID().slice(0, 8)}`,
            graphqlStandInApp(keys),
          );
          const Facts = Schema.Struct({
            address: Schema.Struct({ url: Schema.String, status: Schema.String }),
          });
          const address = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${standIn.id}/host`),
            );
            if (found.address.status !== "ready")
              return yield* Effect.fail(
                new Error(`The stand-in's address is ${found.address.status}`),
              );
            return found.address.url;
          }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
          const upstream = {
            url: new URL("/graphql", address).href,
            keys,
            received: http.get(new URL("/received", address).href).pipe(
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(Received)),
              Effect.orDie,
            ),
            forget: http
              .execute(HttpClientRequest.delete(new URL("/received", address).href))
              .pipe(Effect.orDie, Effect.asVoid),
          };
          const app = yield* deploy(actors.owner, `GraphQL members ${randomUUID().slice(0, 8)}`, [
            graphqlToolsManifest,
            graphqlToolsApp(upstream.url),
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", upstream.keys.many);
          yield* linkKey(actors.member, app.id, "work", upstream.keys.few);
          const owner = yield* agent(actors.owner, "owner");
          const member = yield* agent(actors.member, "member");
          const path = (name: string) => `tools[${JSON.stringify(app.slug)}].tracker.${name}`;
          const searched = (who: typeof owner, step: string) =>
            Effect.map(
              who.tool(step, "search", { namespace: app.slug, query: "", limit: 100 }, Searched),
              (found) => found.items.map((item) => item.path).toSorted(),
            );
          expect(yield* searched(owner, "The owner searches")).toEqual(
            ["mutation_createIssue", "query_issues", "query_viewer"].map(path).toSorted(),
          );
          expect(yield* searched(member, "The member searches")).toEqual(
            ["query_issues", "query_viewer"].map(path).toSorted(),
          );
          yield* upstream.forget;
          const viewer = yield* member.raw("The member calls a query", "call", {
            calls: { path: path("query_viewer"), input: {} },
          });
          const issues = yield* owner.raw("The owner calls a query with a selection", "call", {
            calls: {
              path: path("query_issues"),
              input: { arguments: { first: 1 }, select: "id title" },
            },
          });
          const created = yield* owner.raw("The owner calls a mutation", "call", {
            calls: {
              path: path("mutation_createIssue"),
              input: { arguments: { title: "From the owner" } },
            },
          });
          const refused = yield* member.raw("The member calls the owner's mutation", "call", {
            calls: {
              path: path("mutation_createIssue"),
              input: { arguments: { title: "From the member" } },
            },
          });
          const received = yield* upstream.received;
          yield* evidence.json("graphql-members.json", {
            viewer: viewer.structuredContent,
            issues: issues.structuredContent,
            created: created.structuredContent,
            refused: refused.structuredContent,
            received,
          });
          const value = (structured: unknown) =>
            Schema.decodeUnknownSync(Executed)(structured).execution.value;
          expect(JSON.stringify(value(viewer.structuredContent).value)).toContain('"viewer":"few"');
          expect(JSON.stringify(value(issues.structuredContent).value)).toContain(
            '"title":"First of many"',
          );
          expect(JSON.stringify(value(created.structuredContent).value)).toContain(
            '"title":"From the owner"',
          );
          expect(
            value(refused.structuredContent).ok,
            "the owner's mutation is not the member's",
          ).toBe(false);
          expect(
            received.map((row) => [row.member, row.introspection]),
            "each call went as its caller, and no call introspected",
          ).toEqual([
            ["few", false],
            ["many", false],
            ["many", false],
          ]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
