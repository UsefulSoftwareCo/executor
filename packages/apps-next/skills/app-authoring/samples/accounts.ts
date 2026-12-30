import { Accounts, McpServer, Provider, Settings } from "apps";
import { Gmail } from "apps/providers/google";
import { Config, Cron, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { HttpClient, HttpClientResponse } from "effect/http";

// #region declare
// `user`: each member links their own. `app`: an admin links one for everyone.
export const accounts = Accounts.declare({
  user: { gmail: Gmail },
  app: { slack: Provider.apiKey({ name: "Slack", label: "Bot token", hosts: ["slack.com"] }) },
});

export const settings = Settings.declare({
  DIGEST_CHANNEL: Settings.text("Slack channel for the digest", { default: "#general" }),
  SIGNING_SECRET: Settings.secret("Webhook signing secret"),
});
// #endregion declare

const Profile = Schema.Struct({ emailAddress: Schema.String, messagesTotal: Schema.Number });

// #region mine
// The caller's own account. Declare NotLinked as a failure: the agent gets its message and the
// page where the person links the account.
export const Inbox = Tool.make("inbox_size", {
  description: "How many messages are in the caller's Gmail",
  success: Schema.Struct({ email: Schema.String, messages: Schema.Finite }),
  failure: Accounts.NotLinked,
  dependencies: [HttpClient.HttpClient],
});

export const InboxTools = Toolkit.make(Inbox);

export const InboxLive = InboxTools.toLayer({
  inbox_size: () =>
    Effect.gen(function* () {
      const gmail = yield* accounts.user.gmail.mine;
      const profile = yield* gmail.http
        .get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
        .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Profile)));
      return { email: profile.emailAddress, messages: profile.messagesTotal };
    }).pipe(
      // Anything but NotLinked is not the agent's to fix: it reaches it as an internal error.
      Effect.catchIf(
        (error) => error._tag !== "NotLinked",
        (error) => Effect.die(error),
      ),
    ),
});
// #endregion mine

// #region every-member
// Background work has no caller: go over every member who linked the account. One member's
// failure must not stop the others, so each is handled on its own.
export const DailyCount = ClusterCron.make({
  name: "daily-count",
  cron: Cron.parseUnsafe("0 0 8 * * *", "UTC"),
  execute: Effect.gen(function* () {
    const channel = yield* Config.String("DIGEST_CHANNEL");
    yield* accounts.user.gmail.all.pipe(
      Stream.runForEach((gmail) =>
        gmail.http.get("https://gmail.googleapis.com/gmail/v1/users/me/profile").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Profile)),
          Effect.flatMap((profile) =>
            Effect.log(`${channel}: ${gmail.userId} has ${profile.messagesTotal} messages`),
          ),
          Effect.catch((error) => Effect.logWarning(`skipped ${gmail.userId}`, error)),
        ),
      ),
    );
  }).pipe(Effect.orDie),
});
// #endregion every-member

// #region rejected
// A token used outside HTTP (a CLI, a socket). When the service refuses it, report that same
// token, then read a fresh one. Prefer `http` where you can: it does this itself.
const sendOverSocket = (token: Redacted.Redacted<string>) =>
  Effect.succeed(Redacted.value(token).length > 0 ? ("sent" as const) : ("refused" as const));

export const sendAsCaller = Effect.gen(function* () {
  const gmail = yield* accounts.user.gmail.mine;
  const token = yield* gmail.accessToken;
  if ((yield* sendOverSocket(token)) === "sent") return "sent";
  yield* gmail.reportRejected(token);
  return yield* sendOverSocket(yield* gmail.accessToken);
});
// #endregion rejected

const Mcp = McpServer.toolkit(InboxTools).pipe(
  Layer.provide(InboxLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "inbox",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp, DailyCount);
