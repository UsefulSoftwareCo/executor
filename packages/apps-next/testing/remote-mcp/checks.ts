import { RemoteMcp } from "apps";
import { Cause, Config, Effect, Exit, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { accounts } from "./accounts.ts";
import { calendarSign } from "./clients.ts";

const CheckAccount = Tool.make("check_account", {
  description: "Run the remote server's account check for the caller's tracker or calendar account",
  parameters: Schema.Struct({
    account: Schema.Literals(["tracker", "calendar"]),
    url: Schema.optional(Schema.String),
  }),
  success: Schema.Record(Schema.String, Schema.Unknown),
});

export const CheckTools = Toolkit.make(CheckAccount);

const verdict = (exit: Exit.Exit<object, unknown>): Record<string, unknown> => {
  if (Exit.isSuccess(exit)) return { verdict: "passed", identity: exit.value };
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isNone(failure)) return { verdict: "died", cause: Cause.pretty(exit.cause) };
  const error = failure.value as Record<string, unknown>;
  return typeof error["kind"] === "string"
    ? { verdict: "failed", kind: error["kind"], message: error["message"] }
    : { verdict: "unverified", tag: error["_tag"] ?? null, message: error["message"] ?? null };
};

export const CheckToolsLive = CheckTools.toLayer(
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    return {
      check_account: ({ account, url }) =>
        Effect.gen(function* () {
          const target = url ?? (yield* Config.String("upstream_url").pipe(Effect.orDie));
          const linked =
            account === "tracker"
              ? yield* accounts.user.tracker.mine.pipe(Effect.orDie)
              : yield* accounts.user.calendar.mine.pipe(Effect.orDie);
          const checked =
            account === "tracker"
              ? RemoteMcp.check({ url: target })
              : RemoteMcp.check({ url: target, http: calendarSign });
          return verdict(yield* Effect.exit(checked(linked)));
        }).pipe(Effect.provideService(HttpClient.HttpClient, http)),
    };
  }),
);
