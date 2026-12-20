import type { Accounts } from "apps";
import { Effect, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { calendarApi, gmailApi } from "./google.ts";

export class GoogleFailed extends Schema.TaggedError<GoogleFailed>()("GoogleFailed", {
  message: Schema.String,
}) {}

const read =
  <A, I>(schema: Schema.Codec<A, I>, what: string) =>
  (account: Accounts.Account, request: HttpClientRequest.HttpClientRequest) =>
    account.http.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.catchTags({
        HttpClientError: (error) =>
          Effect.fail(new GoogleFailed({ message: `${what}: ${error.message}` })),
        SchemaError: (error) =>
          Effect.fail(new GoogleFailed({ message: `${what}: ${error.message}` })),
      }),
    );

export interface Interval {
  readonly start: number;
  readonly end: number;
}

const FreeBusy = Schema.Struct({
  calendars: Schema.Record(
    Schema.String,
    Schema.Struct({
      busy: Schema.Array(Schema.Struct({ start: Schema.String, end: Schema.String })),
    }),
  ),
});

export const busy = (account: Accounts.Account, window: Interval) =>
  read(FreeBusy, "Reading free and busy times")(
    account,
    HttpClientRequest.post(`${calendarApi}/freeBusy`).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        timeMin: new Date(window.start).toISOString(),
        timeMax: new Date(window.end).toISOString(),
        items: [{ id: "primary" }],
      }),
    ),
  ).pipe(
    Effect.map((answer): ReadonlyArray<Interval> =>
      (answer.calendars["primary"]?.busy ?? []).map((entry) => ({
        start: Date.parse(entry.start),
        end: Date.parse(entry.end),
      })),
    ),
  );

const Event = Schema.Struct({ id: Schema.String });

export const createEvent = (
  account: Accounts.Account,
  event: Interval & {
    readonly summary: string;
    readonly description: string;
    readonly attendee: string;
  },
) =>
  read(Event, "Adding the chat to the calendar")(
    account,
    HttpClientRequest.post(`${calendarApi}/calendars/primary/events`).pipe(
      HttpClientRequest.setUrlParams({ sendUpdates: "none" }),
      HttpClientRequest.bodyJsonUnsafe({
        summary: event.summary,
        description: event.description,
        start: { dateTime: new Date(event.start).toISOString() },
        end: { dateTime: new Date(event.end).toISOString() },
        attendees: [{ email: event.attendee }],
      }),
    ),
  );

export const deleteEvent = (account: Accounts.Account, id: string) =>
  account.http
    .execute(
      HttpClientRequest.delete(`${calendarApi}/calendars/primary/events/${encodeURIComponent(id)}`),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status === 404 || response.status === 410
          ? Effect.succeed(response)
          : HttpClientResponse.filterStatusOk(response),
      ),
      Effect.asVoid,
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(
          new GoogleFailed({ message: `Removing the chat from the calendar: ${error.message}` }),
        ),
      ),
    );

const Sent = Schema.Struct({ id: Schema.String });

export const sendMail = (
  account: Accounts.Account,
  mail: { readonly to: string; readonly subject: string; readonly body: string },
) =>
  read(Sent, "Sending mail")(
    account,
    HttpClientRequest.post(`${gmailApi}/messages/send`).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        raw: Base64Url.encode(
          [
            `To: ${mail.to}`,
            `Subject: ${mail.subject}`,
            'Content-Type: text/plain; charset="UTF-8"',
            "",
            mail.body,
          ].join("\r\n"),
        ),
      }),
    ),
  );
