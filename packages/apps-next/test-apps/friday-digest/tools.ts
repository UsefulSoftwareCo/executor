import { Session } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
import { isTimeZone } from "./config.ts";
import { setZone, zoneOf } from "./zones.ts";

export class UnknownTimeZone extends Schema.TaggedError<UnknownTimeZone>()("UnknownTimeZone", {
  timeZone: Schema.String,
  message: Schema.String,
}) {}

const SetTimeZone = Tool.make("set_time_zone", {
  description: "Set the caller's time zone (an IANA name such as Europe/London) for their digest",
  parameters: Schema.Struct({ timeZone: Schema.String }),
  success: Schema.Struct({ timeZone: Schema.String }),
  failure: Schema.Union([Session.NoSession, UnknownTimeZone]),
});

const TimeZone = Tool.make("time_zone", {
  description: "The caller's time zone: their own, or the organisation's when they set none",
  success: Schema.Struct({ timeZone: Schema.String }),
  failure: Session.NoSession,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(SetTimeZone, TimeZone);

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const provide = Effect.provideService(SqlClient.SqlClient, sql);
    return {
      set_time_zone: ({ timeZone }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          if (!isTimeZone(timeZone))
            return yield* new UnknownTimeZone({
              timeZone,
              message: `${timeZone} is not a time zone name; use one such as Europe/London.`,
            });
          yield* setZone(user.id, timeZone).pipe(provide, Effect.orDie);
          return { timeZone };
        }),
      time_zone: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          return { timeZone: yield* zoneOf(user.id).pipe(provide, Effect.orDie) };
        }),
    };
  }),
);

export const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "friday-digest",
      version: "1.0.0",
      instructions:
        "Posts each member's merged pull requests to Slack on Fridays at the set time in their time zone. set_time_zone sets the caller's zone.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
