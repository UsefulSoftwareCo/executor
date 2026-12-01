import type { Accounts } from "apps";
import { Effect, Option, Result, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { gmailApi } from "./google.ts";

export class GmailFailed extends Schema.TaggedError<GmailFailed>()("GmailFailed", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
}) {}

export const Message = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  from: Schema.String,
  to: Schema.String,
  subject: Schema.String,
  date: Schema.String,
  snippet: Schema.String,
  labels: Schema.Array(Schema.String),
  listId: Schema.NullOr(Schema.String),
});
export type Message = typeof Message.Type;

export const FullMessage = Schema.Struct({ ...Message.fields, body: Schema.String });
export type FullMessage = typeof FullMessage.Type;

export const Label = Schema.Struct({ id: Schema.String, name: Schema.String, type: Schema.String });

const Header = Schema.Struct({ name: Schema.String, value: Schema.String });

interface Part {
  readonly mimeType?: string | undefined;
  readonly body?: { readonly data?: string | undefined } | undefined;
  readonly parts?: ReadonlyArray<Part> | undefined;
}

const partFields = {
  mimeType: Schema.optional(Schema.String),
  body: Schema.optional(Schema.Struct({ data: Schema.optional(Schema.String) })),
  parts: Schema.optional(Schema.Array(Schema.suspend((): Schema.Codec<Part> => Part))),
};

const Part: Schema.Codec<Part> = Schema.Struct(partFields);

const RawMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  snippet: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  payload: Schema.optional(
    Schema.Struct({ ...partFields, headers: Schema.optional(Schema.Array(Header)) }),
  ),
});
type RawMessage = typeof RawMessage.Type;

const MessageList = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});

const LabelList = Schema.Struct({ labels: Schema.optional(Schema.Array(Label)) });

const Sent = Schema.Struct({ id: Schema.String, threadId: Schema.String });

const header = (raw: RawMessage, name: string) =>
  raw.payload?.headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value;

const decodeText = (data: string | undefined) =>
  data === undefined ? "" : Result.getOrElse(Base64Url.decodeString(data), () => "");

const textOf = (part: Part): Option.Option<string> =>
  part.mimeType === "text/plain" && part.body?.data !== undefined
    ? Option.some(decodeText(part.body.data))
    : Option.firstSomeOf((part.parts ?? []).map(textOf));

const summary = (raw: RawMessage): Message => ({
  id: raw.id,
  threadId: raw.threadId,
  from: header(raw, "From") ?? "",
  to: header(raw, "To") ?? "",
  subject: header(raw, "Subject") ?? "",
  date: header(raw, "Date") ?? "",
  snippet: raw.snippet ?? "",
  labels: raw.labelIds ?? [],
  listId: header(raw, "List-Id") ?? null,
});

const full = (raw: RawMessage): FullMessage => ({
  ...summary(raw),
  body: raw.payload === undefined ? "" : Option.getOrElse(textOf(raw.payload), () => ""),
});

const failed = (what: string) => (error: { readonly message: string }) =>
  new GmailFailed({ message: `${what}: ${error.message}` });

const saidIn = (body: unknown): string | undefined => {
  if (typeof body !== "object" || body === null) return undefined;
  const { error, message, error_description } = body as Record<string, unknown>;
  if (typeof error === "object" && error !== null) {
    const inner = error as { message?: unknown; errors?: ReadonlyArray<{ reason?: unknown }> };
    const reason = inner.errors?.[0]?.reason;
    if (typeof inner.message === "string")
      return typeof reason === "string" ? `${inner.message} (${reason})` : inner.message;
  }
  if (typeof message === "string") return message;
  if (typeof error_description === "string") return error_description;
  return typeof error === "string" ? error : undefined;
};

const refused =
  (what: string) =>
  (error: {
    readonly message: string;
    readonly response?: HttpClientResponse.HttpClientResponse | undefined;
  }) =>
    Effect.gen(function* () {
      const response = error.response;
      if (response === undefined) return yield* failed(what)(error);
      const body = yield* Effect.orElseSucceed(response.json, () => null);
      return yield* new GmailFailed({
        message: `${what}: Gmail answered ${response.status}: ${saidIn(body) ?? error.message}`,
        status: response.status,
      });
    });

const read =
  <A, I>(schema: Schema.Codec<A, I>, what: string) =>
  (account: Accounts.Account, request: HttpClientRequest.HttpClientRequest) =>
    account.http.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.catchTags({
        HttpClientError: refused(what),
        SchemaError: failed(what),
      }),
    );

const getRaw = (account: Accounts.Account, id: string, format: "metadata" | "full") =>
  read(RawMessage, "Reading a message")(
    account,
    HttpClientRequest.get(`${gmailApi}/messages/${encodeURIComponent(id)}`).pipe(
      HttpClientRequest.setUrlParams({ format }),
    ),
  );

const getRawWith = (account: Accounts.Account, id: string, names: ReadonlyArray<string>) =>
  read(RawMessage, "Reading a message's headers")(
    account,
    HttpClientRequest.get(`${gmailApi}/messages/${encodeURIComponent(id)}`).pipe(
      HttpClientRequest.setUrlParams([
        ["format", "metadata"],
        ...names.map((name) => ["metadataHeaders", name] as const),
      ]),
    ),
  );

export const search = (account: Accounts.Account, query: string, max: number) =>
  Effect.gen(function* () {
    const list = yield* read(MessageList, "Searching mail")(
      account,
      HttpClientRequest.get(`${gmailApi}/messages`).pipe(
        HttpClientRequest.setUrlParams({ q: query, maxResults: String(max) }),
      ),
    );
    return yield* Effect.forEach(
      list.messages ?? [],
      (entry) => Effect.map(getRaw(account, entry.id, "metadata"), summary),
      { concurrency: 5 },
    );
  });

export const get = (account: Accounts.Account, id: string) =>
  Effect.map(getRaw(account, id, "full"), full);

export const modify = (
  account: Accounts.Account,
  id: string,
  change: { readonly add: ReadonlyArray<string>; readonly remove: ReadonlyArray<string> },
) =>
  read(RawMessage, "Changing a message's labels")(
    account,
    HttpClientRequest.post(`${gmailApi}/messages/${encodeURIComponent(id)}/modify`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ addLabelIds: change.add, removeLabelIds: change.remove }),
    ),
  ).pipe(Effect.map(summary));

export const archive = (account: Accounts.Account, id: string) =>
  modify(account, id, { add: [], remove: ["INBOX"] });

export const labels = (account: Accounts.Account) =>
  read(LabelList, "Listing labels")(account, HttpClientRequest.get(`${gmailApi}/labels`)).pipe(
    Effect.map((list) => list.labels ?? []),
  );

export interface Outgoing {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly messageId?: string | undefined;
}

export const rfc2822 = (mail: Outgoing) =>
  [
    `To: ${mail.to}`,
    `Subject: ${mail.subject}`,
    ...(mail.messageId === undefined ? [] : [`Message-ID: <${mail.messageId}>`]),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    mail.body,
  ].join("\r\n");

export const send = (account: Accounts.Account, mail: Outgoing) =>
  read(Sent, "Sending mail")(
    account,
    HttpClientRequest.post(`${gmailApi}/messages/send`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ raw: Base64Url.encode(rfc2822(mail)) }),
    ),
  );

const Watched = Schema.Struct({ historyId: Schema.String, expiration: Schema.String });

export const watch = (account: Accounts.Account, topicName: string) =>
  read(Watched, "Registering for Gmail's notifications")(
    account,
    HttpClientRequest.post(`${gmailApi}/watch`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ topicName, labelIds: ["INBOX"] }),
    ),
  ).pipe(Effect.map((watched) => ({ expiresAt: Number(watched.expiration) })));

export const stopWatching = (account: Accounts.Account) =>
  account.http
    .execute(HttpClientRequest.post(`${gmailApi}/stop`))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.asVoid,
      Effect.catchTag("HttpClientError", refused("Stopping Gmail's notifications")),
    );

export const inboxIds = (account: Accounts.Account, max: number) =>
  read(MessageList, "Listing the inbox")(
    account,
    HttpClientRequest.get(`${gmailApi}/messages`).pipe(
      HttpClientRequest.setUrlParams({ labelIds: "INBOX", maxResults: String(max) }),
    ),
  ).pipe(Effect.map((list) => (list.messages ?? []).map((entry) => entry.id)));

export const listHeaders = ["List-Unsubscribe", "List-Id"];

export const headers = (account: Accounts.Account, id: string) =>
  getRawWith(account, id, listHeaders).pipe(
    Effect.map(
      (raw) =>
        Object.fromEntries(
          (raw.payload?.headers ?? []).map((entry) => [entry.name.toLowerCase(), entry.value]),
        ) as Readonly<Record<string, string>>,
    ),
  );
