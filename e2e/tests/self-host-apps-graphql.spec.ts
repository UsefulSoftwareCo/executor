import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  graphqlHostUpstream,
  graphqlToolsApp,
  graphqlToolsManifest,
} from "../support/graphql-host-upstream.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Executed = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({ ok: Schema.Boolean, value: Schema.optional(Schema.Unknown) }),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Self-host GraphQL tools", (it) => {
  it.effect(
    scenarios.selfHostAppsGraphqlMembers.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const upstream = yield* graphqlHostUpstream;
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
