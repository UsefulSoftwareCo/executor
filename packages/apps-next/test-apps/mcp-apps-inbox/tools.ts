import { Accounts, Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { accounts } from "./accounts.ts";
import { GmailFailed, Message, recent } from "./gmail.ts";
import { inboxUri } from "./page.ts";

export const ListInbox = Tool.make("list_inbox", {
  description:
    "The caller's most recent Gmail messages, shown as a list in clients that support MCP Apps.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    max: Schema.optionalKey(Schema.Finite),
  }),
  success: Schema.Struct({ messages: Schema.Array(Message) }),
  failure: Schema.Union([
    Session.NoSession,
    Accounts.NotLinked,
    Accounts.NeedsReconnection,
    GmailFailed,
  ]),
  dependencies: [HttpClient.HttpClient],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Meta, { ui: { resourceUri: inboxUri } });

export const InboxTools = Toolkit.make(ListInbox);

export const InboxToolsLive = InboxTools.toLayer({
  list_inbox: ({ query, max }) =>
    Effect.gen(function* () {
      const gmail = yield* accounts.user.gmail.mine;
      const messages = yield* recent(gmail, query ?? "in:inbox", Math.min(max ?? 10, 25));
      return { messages };
    }).pipe(Effect.catchTag("AccountUnavailable", (error) => Effect.die(error))),
});
