import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { BaseUrl, emulatorRequest, withoutEmulatorTracing } from "./emulators.ts";

const Instance = Schema.Struct({ providerBaseUrl: BaseUrl });
const Issued = Schema.Struct({
  credential: Schema.Struct({
    client_id: Schema.NonEmptyString,
    client_secret: Schema.NonEmptyString,
  }),
});

const Watches = Schema.Struct({
  data: Schema.Struct({
    "google.gmail.watchStates": Schema.optional(
      Schema.Struct({
        entries: Schema.Array(
          Schema.Tuple([Schema.String, Schema.Struct({ topicName: Schema.String })]),
        ),
      }),
    ),
  }),
});

const Preview = Schema.Struct({
  pushes: Schema.Array(
    Schema.Struct({
      subscription: Schema.String,
      url: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      body: Schema.String,
    }),
  ),
});

export interface SeededMessage {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly labels?: ReadonlyArray<string>;
  readonly headers?: Readonly<Record<string, string>>;
}

const rawMessage = (message: SeededMessage) =>
  Buffer.from(
    [
      `From: ${message.from}`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${randomUUID()}@emulator.test>`,
      ...Object.entries(message.headers ?? {}).map(([name, value]) => `${name}: ${value}`),
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "",
      message.body,
    ].join("\r\n"),
  ).toString("base64url");

export const googleEmulator = (input: { readonly name: string; readonly redirectUri: string }) =>
  Effect.gen(function* () {
    const { providerBaseUrl: base } = yield* emulatorRequest(
      "https://google.emulators.dev",
      "/_emulate/instances",
      { instance: `executor-${input.name}` },
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
    const issued = yield* emulatorRequest(base, "/_emulate/credentials", {
      type: "oauth-authorization-code",
      name: `Executor ${input.name}`,
      redirect_uris: [input.redirectUri],
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Issued)));
    const http = yield* HttpClient.HttpClient;
    const seed = (payload: unknown) =>
      emulatorRequest(base, "/_emulate/seed", payload).pipe(Effect.asVoid);
    return {
      base,
      host: new URL(base).host,
      gmailApi: `${base}/gmail/v1/users/me`,
      client: {
        clientId: issued.credential.client_id,
        clientSecret: Redacted.make(issued.credential.client_secret),
      },
      addUser: (user: { readonly email: string; readonly name: string }) =>
        seed({ users: [{ ...user, email_verified: true }] }),
      deliver: (to: string, message: SeededMessage) =>
        seed({
          messages: [
            {
              user_email: to,
              from: message.from,
              to: message.to,
              subject: message.subject,
              body_text: message.body,
              raw: rawMessage(message),
              label_ids: message.labels ?? ["INBOX", "UNREAD"],
            },
          ],
        }),
      consent: (authorizationUrl: string, email: string) =>
        Effect.gen(function* () {
          const asked = new URL(authorizationUrl).searchParams;
          const form = new URLSearchParams({ email });
          for (const field of [
            "redirect_uri",
            "scope",
            "state",
            "nonce",
            "client_id",
            "code_challenge",
            "code_challenge_method",
          ]) {
            form.set(field, asked.get(field) ?? "");
          }
          const response = yield* withoutEmulatorTracing(
            http.execute(
              HttpClientRequest.post(`${base}/o/oauth2/v2/auth/callback`).pipe(
                HttpClientRequest.bodyUrlParams(form),
              ),
            ),
          ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
          const location = response.headers["location"];
          if (response.status !== 302 || location === undefined) {
            return yield* Effect.die(`The emulator's consent answered ${response.status}`);
          }
          return location;
        }).pipe(Effect.scoped),
      addEvent: (
        email: string,
        event: { readonly summary: string; readonly start: Date; readonly end: Date },
      ) =>
        seed({
          calendar_events: [
            {
              user_email: email,
              summary: event.summary,
              start_date_time: event.start.toISOString(),
              end_date_time: event.end.toISOString(),
            },
          ],
        }),
      readAs: (email: string) =>
        Effect.gen(function* () {
          const minted = yield* emulatorRequest(base, "/_emulate/credentials", {
            type: "bearer-token",
            login: email,
            scopes: ["https://mail.google.com/", "https://www.googleapis.com/auth/calendar"],
          }).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.Struct({ credential: Schema.Struct({ token: Schema.String }) }),
              ),
            ),
          );
          const token = Redacted.make(minted.credential.token);
          return (path: string) => emulatorRequest(base, path, undefined, Redacted.value(token));
        }),
      subscribe: (input: {
        readonly name: string;
        readonly topic: string;
        readonly pushEndpoint: string;
        readonly serviceAccount: string;
      }) =>
        emulatorRequest(base, "/_emulate/google/pubsub/subscriptions", {
          name: input.name,
          topic: input.topic,
          push_endpoint: input.pushEndpoint,
          service_account_email: input.serviceAccount,
        }).pipe(Effect.asVoid),
      arrive: (message: {
        readonly to: string;
        readonly from: string;
        readonly subject: string;
        readonly text: string;
        readonly headers?: Readonly<Record<string, string>>;
      }) =>
        emulatorRequest(base, "/_emulate/google/gmail/arrive", {
          to: message.to,
          from: message.from,
          subject: message.subject,
          text: message.text,
          headers: Object.entries(message.headers ?? {}).map(([name, value]) => ({ name, value })),
        }).pipe(Effect.asVoid),
      previewPushes: (email: string) =>
        emulatorRequest(base, "/_emulate/google/gmail/preview-push", { email }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Preview)),
          Effect.map(({ pushes }) => pushes),
        ),
      deliveries: emulatorRequest(base, "/_emulate/google/pubsub/deliveries"),
      subscriptions: emulatorRequest(base, "/_emulate/google/pubsub/subscriptions"),
      state: emulatorRequest(base, "/_emulate/state"),
      watching: (email: string) =>
        emulatorRequest(base, "/_emulate/state").pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Watches)),
          Effect.map(
            (state) =>
              (state.data["google.gmail.watchStates"]?.entries ?? []).find(
                ([address]) => address === email,
              )?.[1].topicName,
          ),
        ),
    };
  });

export type GoogleEmulator = Effect.Success<ReturnType<typeof googleEmulator>>;
