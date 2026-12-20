// #region events
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const Issue = Schema.Struct({ repo: Schema.String, number: Schema.Finite, title: Schema.String });

export const IssueOpened = McpServer.event("issue.opened", {
  description: "An issue was opened in a watched repository.",
  payload: Issue,
  filters: ["repo"],
});

const OpenIssue = Tool.make("open_issue", {
  description: "Record an issue and announce it",
  parameters: Issue,
  success: Schema.Struct({ opened: Schema.Boolean }),
});

const Tools = Toolkit.make(OpenIssue);

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      open_issue: (issue) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO issues (repo, number, title) VALUES (${issue.repo}, ${issue.number}, ${issue.title})`;
              yield* IssueOpened.emit(issue, { id: `${issue.repo}#${issue.number}` });
              return { opened: true };
            }),
          )
          .pipe(Effect.orDie),
    };
  }),
);

const Mcp = Layer.mergeAll(McpServer.toolkit(Tools), McpServer.events(IssueOpened)).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "issues",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
// #endregion events
