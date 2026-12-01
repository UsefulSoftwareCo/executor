import { McpServer, Session } from "apps";
import { GraphQl } from "apps/graphql";
import { Config, Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

const parts = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* Config.String("graphql_url");
    return Layer.mergeAll(
      GraphQl.tools({
        prefix: "tracker",
        description: "The tracker's issues, as each member sees them.",
        url,
        http: Effect.map(accounts.user.tracker.mine, (account) => account.http),
      }),
      GraphQl.tools({
        prefix: "open",
        description: "The tracker's public issues.",
        url,
      }),
      GraphQl.tools({
        prefix: "limited",
        description: "A few of the tracker's fields, with the page size set by the app.",
        url,
        operations: {
          allow: ["query_issues", "query_issue", "mutation_createIssue", "query_nope"],
        },
        approval: ({ tool, input }) =>
          tool === "mutation_createIssue"
            ? "ask"
            : tool === "query_issues"
              ? "allow"
              : tool === "query_issue" &&
                  typeof input === "object" &&
                  input !== null &&
                  "arguments" in input &&
                  typeof input.arguments === "object" &&
                  input.arguments !== null &&
                  "first" in input.arguments
                ? "allow"
                : undefined,
        provided: {
          first: Effect.succeed(1),
          teamId: Effect.map(Session.current, (session) => session.organization.id),
        },
      }),
    );
  }),
);

export const Mcp = parts.pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "graphql-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
