import type { Accounts } from "apps";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { gmailApi } from "./google.ts";

export class GmailFailed extends Schema.TaggedError<GmailFailed>()("GmailFailed", {
  message: Schema.String,
}) {}

export const Message = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  subject: Schema.String,
  date: Schema.String,
  snippet: Schema.String,
  unread: Schema.Boolean,
});
export type Message = typeof Message.Type;

const Header = Schema.Struct({ name: Schema.String, value: Schema.String });

const RawMessage = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  payload: Schema.optional(Schema.Struct({ headers: Schema.optional(Schema.Array(Header)) })),
});
type RawMessage = typeof RawMessage.Type;

const MessageList = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});

const header = (raw: RawMessage, name: string) =>
  raw.payload?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value ??
  "";

const summary = (raw: RawMessage): Message => ({
  id: raw.id,
  from: header(raw, "From"),
  subject: header(raw, "Subject"),
  date: header(raw, "Date"),
  snippet: raw.snippet ?? "",
  unread: (raw.labelIds ?? []).includes("UNREAD"),
});

const read =
  <A, I>(schema: Schema.Codec<A, I>, what: string) =>
  (account: Accounts.Account, request: HttpClientRequest.HttpClientRequest) =>
    account.http.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.catchTags({
        HttpClientError: (error) =>
          Effect.fail(new GmailFailed({ message: `${what}: ${error.message}` })),
        SchemaError: (error) =>
          Effect.fail(new GmailFailed({ message: `${what}: ${error.message}` })),
      }),
    );

export const recent = (account: Accounts.Account, query: string, max: number) =>
  Effect.gen(function* () {
    const list = yield* read(MessageList, "Searching mail")(
      account,
      HttpClientRequest.get(`${gmailApi}/messages`).pipe(
        HttpClientRequest.setUrlParams({ q: query, maxResults: String(max) }),
      ),
    );
    return yield* Effect.forEach(
      list.messages ?? [],
      (entry) =>
        Effect.map(
          read(RawMessage, "Reading a message")(
            account,
            HttpClientRequest.get(`${gmailApi}/messages/${encodeURIComponent(entry.id)}`).pipe(
              HttpClientRequest.setUrlParams({
                format: "metadata",
                metadataHeaders: ["From", "Subject", "Date"],
              }),
            ),
          ),
          summary,
        ),
      { concurrency: 5 },
    );
  });
