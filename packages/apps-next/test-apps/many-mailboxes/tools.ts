import { Accounts, Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import { gmailApi } from "./google.ts";
import { pushAddress } from "./webhook.ts";

const Profile = Schema.Struct({ emailAddress: Schema.String });

const addressOf = (account: Accounts.Account) =>
  account.http.get(`${gmailApi}/profile`).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Profile)),
    Effect.map((profile) => profile.emailAddress),
    Effect.catchTags({
      HttpClientError: (error) =>
        new Gmail.GmailFailed({ message: `Reading the profile: ${error.message}` }),
      SchemaError: (error) =>
        new Gmail.GmailFailed({ message: `Reading the profile: ${error.message}` }),
    }),
  );

const Failure = Schema.Union([
  Session.NoSession,
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  Accounts.AccountUnavailable,
  Gmail.GmailFailed,
]);

const Mailbox = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  email: Schema.NullOr(Schema.String),
});

const Mailboxes = Tool.make("mailboxes", {
  description: "The caller's linked Gmail accounts, each with the id the other tools take",
  success: Schema.Array(Mailbox),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

const Labels = Tool.make("labels", {
  description: "One of the caller's Gmail accounts, by its id: its address and its labels",
  parameters: Schema.Struct({ accountId: Schema.String }),
  success: Schema.Struct({ email: Schema.String, labels: Schema.Array(Schema.String) }),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

const Pushes = Tool.make("pushes", {
  description: "Gmail's notifications this app has taken, each with the account it reached",
  success: Schema.Array(
    Schema.Struct({ messageId: Schema.String, accountId: Schema.String, email: Schema.String }),
  ),
}).annotate(Tool.Readonly, true);

const PushAddress = Tool.make("push_address", {
  description: "The address for Gmail's Pub/Sub push",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

export const MailboxTools = Toolkit.make(Mailboxes, Labels, Pushes, PushAddress);

export const MailboxToolsLive = MailboxTools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      mailboxes: () =>
        Effect.gen(function* () {
          const mine = yield* accounts.user.mail.mine;
          const known = yield* sql<{ account_id: string; email: string | null }>`
            SELECT account_id, email FROM mailboxes`.pipe(Effect.orDie);
          const emails = new Map(known.map((row) => [row.account_id, row.email]));
          return mine.map((account) => ({
            id: account.id,
            label: account.label,
            email: emails.get(account.id) ?? null,
          }));
        }),
      labels: ({ accountId }) =>
        Effect.gen(function* () {
          const account = yield* accounts.user.mail.pick(accountId);
          const email = yield* addressOf(account);
          const labels = yield* Gmail.labels(account);
          return { email, labels: labels.map((label) => label.name) };
        }),
      pushes: () =>
        sql<{ message_id: string; account_id: string; email: string }>`
          SELECT message_id, account_id, email FROM pushes ORDER BY at, message_id`.pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              messageId: row.message_id,
              accountId: row.account_id,
              email: row.email,
            })),
          ),
          Effect.orDie,
        ),
      push_address: () => pushAddress,
    };
  }),
);
