/**
 * Not one of the example apps: the platform's own check of app events. `open_issue` records an
 * issue and emits `issue.opened` in one transaction, which `fail` rolls back after the emit;
 * `announce` emits outside any transaction, for the `member` it is given, and then fails when asked; `age_event` moves an
 * emitted event's write back by `days`, so a test can see what Executor does with an old one. Its
 * tests read what it emitted through `apps/testing`'s `events`.
 */
import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const Issue = Schema.Struct({ repo: Schema.String, number: Schema.Finite, title: Schema.String });

export const IssueOpened = McpServer.event("issue.opened", {
  description: "An issue was opened in a watched repository.",
  payload: Issue,
  filters: ["repo"],
});

const OpenIssue = Tool.make("open_issue", {
  description: "Record an issue and announce it; fail rolls the whole transaction back",
  parameters: Schema.Struct({ ...Issue.fields, fail: Schema.Boolean }),
  success: Schema.Struct({ opened: Schema.Boolean }),
  failure: Refused,
});

const Announce = Tool.make("announce", {
  description: "Announce an issue outside any transaction, then fail if asked",
  parameters: Schema.Struct({
    ...Issue.fields,
    fail: Schema.Boolean,
    id: Schema.optionalKey(Schema.String),
    member: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ announced: Schema.Boolean }),
  failure: Refused,
});

const AgeEvent = Tool.make("age_event", {
  description: "Move an emitted event's write back by some days",
  parameters: Schema.Struct({ id: Schema.String, days: Schema.Finite }),
  success: Schema.Struct({ aged: Schema.Boolean }),
});

const Tools = Toolkit.make(OpenIssue, Announce, AgeEvent);

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      open_issue: ({ fail, ...issue }) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT INTO issues (repo, number, title) VALUES (${issue.repo}, ${issue.number}, ${issue.title})`.pipe(
                Effect.orDie,
              );
              yield* IssueOpened.emit(issue, { id: `${issue.repo}#${issue.number}` }).pipe(
                Effect.orDie,
              );
              if (fail) return yield* new Refused({ message: "rolled back" });
              return { opened: true };
            }),
          )
          .pipe(Effect.catchTag("SqlError", Effect.die)),
      age_event: ({ id, days }) =>
        sql`UPDATE apps_event_outbox SET written_at = written_at - ${days * 24 * 60 * 60_000} WHERE event_id = ${id}`.pipe(
          Effect.orDie,
          Effect.as({ aged: true }),
        ),
      announce: ({ fail, id, member, ...issue }) =>
        Effect.gen(function* () {
          yield* IssueOpened.emit(issue, {
            ...(id === undefined ? {} : { id }),
            ...(member === undefined ? {} : { member }),
          }).pipe(Effect.orDie);
          if (fail) return yield* new Refused({ message: "failed after the emit" });
          return { announced: true };
        }),
    };
  }),
);

const Mcp = Layer.mergeAll(McpServer.toolkit(Tools), McpServer.events(IssueOpened)).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "events",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
