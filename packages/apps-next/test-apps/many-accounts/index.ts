/**
 * Not one of the example apps: the platform's own check that a `Provider.many` slot holds several
 * accounts per member, lists them with their ids, and picks one by id.
 */
import { Accounts, Provider, Session } from "apps";
import { Effect, Layer, Schema, Stream } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

export const Service = Provider.oauth2({
  name: "Service",
  authorizationUrl: "https://service.example/authorize",
  tokenUrl: "https://service.example/token",
  hosts: ["service.example"],
  check: (account) =>
    account.http.get("https://service.example/me").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.String }))),
      Effect.map((me) => ({ externalId: me.id })),
    ),
});

export const accounts = Accounts.declare({
  user: { mail: Provider.many(Service), calendar: Service },
  app: { shared: Provider.many(Service) },
});

export const linkedIds: Array<{ readonly kind: string; readonly id: string }> = [];

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => Effect.sync(() => linkedIds.push({ kind: "link", id: event.account.id })),
  onUnlink: (event) => Effect.sync(() => linkedIds.push({ kind: "unlink", id: event.account.id })),
});

const Failure = Schema.Union([
  Session.NoSession,
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  Accounts.AccountUnavailable,
]);
const Mailbox = Schema.Struct({ id: Schema.String, label: Schema.String });
const Me = Schema.Struct({ id: Schema.String });

const Mailboxes = Tool.make("mailboxes", {
  description: "The caller's linked mail accounts",
  success: Schema.Array(Mailbox),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
});
const WhoIs = Tool.make("who_is", {
  description: "Who one of the caller's mail accounts is at the service",
  parameters: Schema.Struct({ accountId: Schema.String }),
  success: Schema.String,
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
});
const Shared = Tool.make("shared", {
  description: "The app's shared accounts",
  success: Schema.Array(Mailbox),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
});

const Everyone = Tool.make("everyone", {
  description: "Every member's mail accounts",
  success: Schema.Array(Schema.Struct({ id: Schema.String, userId: Schema.String })),
  failure: Failure,
  dependencies: [HttpClient.HttpClient],
});

const Tools = Toolkit.make(Mailboxes, WhoIs, Shared, Everyone);

const ToolsLive = Tools.toLayer({
  mailboxes: () =>
    Effect.map(accounts.user.mail.mine, (all) =>
      all.map((account) => ({ id: account.id, label: account.label })),
    ),
  who_is: ({ accountId }) =>
    accounts.user.mail.pick(accountId).pipe(
      Effect.flatMap((account) => account.http.get("https://service.example/me")),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)),
      Effect.map((me) => me.id),
      Effect.catchTag(
        ["HttpClientError", "SchemaError"],
        (error) => new Accounts.AccountUnavailable({ account: "mail", message: error.message }),
      ),
    ),
  everyone: () =>
    accounts.user.mail.all.pipe(
      Stream.map((account) => ({ id: account.id, userId: account.userId ?? "" })),
      Stream.runCollect,
    ),
  shared: () =>
    Effect.map(accounts.app.shared, (all) =>
      all.map((account) => ({ id: account.id, label: account.label })),
    ),
});

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "many-accounts",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
