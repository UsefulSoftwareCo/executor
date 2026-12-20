import { Accounts, Provider, Session } from "apps";
import { Gmail } from "apps/providers/google";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

// #region declare
export const accounts = Accounts.declare({
  user: { mail: Provider.many(Gmail), calendar: Gmail },
});
// #endregion declare

const Mailbox = Schema.Struct({ id: Schema.String, label: Schema.String });
const Label = Schema.Struct({ name: Schema.String });
const Failure = Schema.Union([Session.NoSession, Accounts.NotLinked, Accounts.AccountUnavailable]);

// #region pick
// One tool lists the caller's accounts with their ids; the others take an id.
export const Mailboxes = Tool.make("mailboxes", {
  description: "The caller's linked Gmail accounts, each with the id the other tools take",
  success: Schema.Array(Mailbox),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

export const Labels = Tool.make("labels", {
  description: "The labels of one of the caller's Gmail accounts, by its id",
  parameters: Schema.Struct({ accountId: Schema.String }),
  success: Schema.Array(Schema.String),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);

export const MailTools = Toolkit.make(Mailboxes, Labels);

export const MailLive = MailTools.toLayer({
  mailboxes: () =>
    Effect.map(accounts.user.mail.mine, (all) =>
      all.map((account) => ({ id: account.id, label: account.label })),
    ),
  labels: ({ accountId }) =>
    Effect.gen(function* () {
      const account = yield* accounts.user.mail.pick(accountId);
      const { labels } = yield* account.http
        .get("https://gmail.googleapis.com/gmail/v1/users/me/labels")
        .pipe(
          Effect.flatMap(
            HttpClientResponse.schemaBodyJson(Schema.Struct({ labels: Schema.Array(Label) })),
          ),
          Effect.orDie,
        );
      return labels.map((label) => label.name);
    }),
});
// #endregion pick
